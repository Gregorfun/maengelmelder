import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { ROOT } from './config.js';
import { sessionMiddleware } from './auth.js';
import { HttpError } from './http.js';
import { createLoginLimiter, errorHandler, sameOriginOnly, securityHeaders } from './middleware.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import vehicleRoutes from './routes/vehicles.js';
import reportRoutes from './routes/reports.js';
import orderRoutes from './routes/orders.js';
import { dashboardRoutes, fileRoutes } from './routes/misc.js';
import { kbRoutes, vehicleFileRoutes } from './routes/vehicle-file.js';
import vehicleEditRoutes from './routes/vehicle-edit.js';
import dispoRoutes from './routes/dispo.js';
import messageRoutes from './routes/messages.js';
import inspectionRoutes from './routes/inspections.js';
import roleRoutes from './routes/roles.js';
import onboardingRoutes from './routes/onboarding.js';
import { createOnboardingWorker } from './onboarding.js';

const PUBLIC_DIR = path.join(ROOT, 'public');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

export function createApp({ config, db, logger = console, aiClient }) {
  const app = express();
  const limiter = createLoginLimiter();
  app.locals.limiter = limiter;

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(securityHeaders(config));

  // ---------- API
  const api = express.Router();
  api.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  api.get('/health', (req, res) => {
    db.prepare('SELECT 1').get();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ status: 'ok', version: VERSION, time: new Date().toISOString() });
  });
  api.use(sameOriginOnly(config));
  api.use(express.json({ limit: '2mb' })); // 2 MB wegen Fuhrpark-CSV-Import
  api.use(sessionMiddleware(db, config));

  // Aufbereitung neu eingelesener Unterlagen im Hintergrund (je App eine Warteschlange)
  const onboarding = createOnboardingWorker({ db, config, logger });
  app.locals.onboarding = onboarding;
  const deps = { db, config, limiter, logger, aiClient, onboarding };
  api.use('/auth', authRoutes(deps));
  api.use('/users', userRoutes(deps));
  api.use('/vehicles', vehicleRoutes(deps));
  api.use('/vehicles', vehicleFileRoutes(deps));
  api.use('/vehicles', vehicleEditRoutes(deps));
  api.use('/dispo', dispoRoutes(deps));
  api.use('/messages', messageRoutes(deps));
  api.use('/inspections', inspectionRoutes(deps));
  api.use('/roles', roleRoutes(deps));
  api.use('/einlesen', onboardingRoutes(deps));
  api.use('/kb', kbRoutes(deps));
  api.use('/reports', reportRoutes(deps));
  api.use('/orders', orderRoutes(deps));
  api.use('/files', fileRoutes(deps));
  api.use('/dashboard', dashboardRoutes(deps));
  api.use((req) => {
    throw new HttpError(404, `API-Pfad nicht gefunden: ${req.method} ${req.originalUrl}`);
  });
  app.use('/api', api);

  // ---------- Druckseiten (eigene Routen mit Print-CSS)
  app.get('/druck/auftrag/:id', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'druck', 'auftrag.html')));
  app.get('/druck/pruefauftrag/:id', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'druck', 'pruefauftrag.html')));
  app.get('/druck/qr-aufkleber', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'druck', 'qr-aufkleber.html')));

  // QR-Decoder für Browser ohne BarcodeDetector (iPhone, Firefox) – lokal ausgeliefert, kein CDN
  app.get('/vendor/jsQR.js', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.type('text/javascript').sendFile(path.join(ROOT, 'node_modules', 'jsqr', 'dist', 'jsQR.js'));
  });

  // ---------- Oberfläche (statisch). no-cache = immer neu validieren (ETag), damit Updates sofort ankommen.
  app.use(express.static(PUBLIC_DIR, {
    index: 'index.html',
    setHeaders: (res, filePath) => {
      res.setHeader('Cache-Control', 'no-cache');
      if (filePath.endsWith('sw.js')) res.setHeader('Service-Worker-Allowed', '/');
    },
  }));

  app.use(errorHandler(config, logger));
  return app;
}

export { VERSION };
