// Neue Fahrzeuge einlesen: Checkliste der Unterlagen je Fahrzeug, Upload, „gibt es nicht“, vom Modell übernehmen.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { requirePerm } from '../auth.js';
import { HttpError, id, notFound, text } from '../http.js';
import { ONBOARDING_MAX_MB } from '../../public/js/constants.js';
import {
  acceptUpload, adoptDoc, changeModel, checkCompletion, createJob, getJob, jobJson, listJobs, openJobCount, reopenDoc,
  retryDoc, skipDoc,
} from '../onboarding.js';
import { decodeName } from '../uploads.js';

export default function onboardingRoutes({ db, config, logger, onboarding }) {
  const r = Router();
  r.use(requirePerm('fahrzeuge_anlegen', 'fahrzeuge_verwalten'));

  const tmpDir = path.join(config.dataDir, 'tmp');
  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => {
        fs.mkdirSync(tmpDir, { recursive: true });
        cb(null, tmpDir);
      },
      filename: (req, file, cb) => {
        file.originalname = decodeName(file.originalname);
        cb(null, `${crypto.randomBytes(16).toString('hex')}.upload`);
      },
    }),
    limits: { fileSize: ONBOARDING_MAX_MB * 1024 * 1024, files: 1, fields: 10 },
  });

  function loadJob(req) {
    const vehicleId = id(req.params.vehicleId, 'Fahrzeug');
    const job = getJob(db, vehicleId);
    if (!job) throw notFound('Einlese-Job');
    return job;
  }
  const reply = (res, job) => res.json({ job: jobJson(db, db.prepare('SELECT * FROM onboarding_jobs WHERE id = ?').get(job.id)) });

  r.get('/', (req, res) => res.json({ jobs: listJobs(db) }));
  r.get('/counts', (req, res) => res.json({ open: openJobCount(db) }));
  r.get('/:vehicleId', (req, res) => reply(res, loadJob(req)));

  // Job nachträglich für ein vorhandenes Fahrzeug starten (z. B. wenn Unterlagen später auftauchen)
  r.post('/:vehicleId', (req, res) => {
    const v = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(id(req.params.vehicleId, 'Fahrzeug'));
    if (!v) throw notFound('Fahrzeug');
    const job = createJob(db, config, v, req.user.id, { logger });
    res.status(201);
    reply(res, job);
  });

  r.patch('/:vehicleId', (req, res) => {
    const job = loadJob(req);
    changeModel(db, job, req.body?.model);
    checkCompletion(db, config, job.id, { logger });
    reply(res, job);
  });

  r.post('/:vehicleId/docs/:kind/upload', upload.single('file'), async (req, res) => {
    const file = req.file;
    try {
      const job = loadJob(req);
      if (!file) throw new HttpError(400, 'Bitte eine Datei auswählen.');
      await acceptUpload(db, config, job, req.params.kind, file, {
        variant: req.body?.variant === 'fahrzeug' ? 'fahrzeug' : 'modell',
        userId: req.user.id,
      });
      checkCompletion(db, config, job.id, { logger });
      onboarding.kick();
      reply(res, job);
    } catch (e) {
      if (file) fs.rmSync(file.path, { force: true });
      throw e;
    }
  });

  r.post('/:vehicleId/docs/:kind/:action', (req, res) => {
    const job = loadJob(req);
    const { kind, action } = req.params;
    if (action === 'skip') skipDoc(db, job, kind, text(req.body?.note, 'Begründung', { max: 300 }), req.user.id);
    else if (action === 'adopt') adoptDoc(db, job, kind, req.user.id);
    else if (action === 'reopen') reopenDoc(db, job, kind, req.user.id);
    else if (action === 'retry') {
      retryDoc(db, job, kind, req.user.id);
      onboarding.kick();
    } else throw new HttpError(404, 'Unbekannte Aktion.');
    checkCompletion(db, config, job.id, { logger });
    reply(res, job);
  });

  return r;
}
