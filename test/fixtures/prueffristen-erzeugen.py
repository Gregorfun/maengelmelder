import openpyxl, datetime as dt
from openpyxl.styles import Font
D=dt.date
# 1) Liste: eine Zeile je Prüfung, Titelzeilen oben
wb=openpyxl.Workbook(); ws=wb.active; ws.title='Prüffristen 2026'
ws['A1']='Prüffristen Fuhrpark'; ws['A1'].font=Font(bold=True)
ws['A2']='Stand: 01.12.2026'
ws.append([])
ws.append(['Fzg.-Nr.','Bezeichnung','Prüfung','letzte Prüfung','nächste Prüfung','Intervall','Bemerkung'])
rows=[
 [4,'Grove GMK 5120 L','UVV',D(2026,3,15),None,'12 Monate','Sachkundiger Müller'],
 ['004','Grove GMK 5120 L','Sachverständigenprüfung',D(2023,5,10),D(2027,5,10),'4 Jahre',None],
 [1012,'LTM 1110','HU',None,'03/2027',None,None],
 [1012,'LTM 1110','Tacho',D(2025,1,20),None,24,None],
 ['SO-FB 2030','LTM 1090','UVV',D(2025,11,1),None,12,'Mängel behoben'],
 [9999,'gibts nicht','UVV',D(2026,1,1),None,12,None],
 [1036,'LTM 1060','Abgasuntersuchung',D(2026,2,1),D(2027,2,1),None,None],
 [1036,'LTM 1060','UVV','ca. März','',None,None],
 [None,None,None,None,None,None,'Summe'],
]
for r in rows: ws.append(r)
for c in ws['D']+ws['E']:
  if isinstance(c.value,dt.date): c.number_format='DD.MM.YYYY'
h=wb.create_sheet('versteckt'); h['A1']='x'; h.sheet_state='hidden'
wb.save('liste.xlsx')

# 2) Matrix: eine Zeile je Fahrzeug
wb=openpyxl.Workbook(); ws=wb.active; ws.title='Fuhrpark'
ws.append(['Kran','Kennzeichen','UVV','HU fällig','SP','Tacho bis','Wartung Bh fällig','Info'])
ws.append(['008','SO-FB 2008',D(2026,4,1),'05/27','-',D(2026,12,20),12500,'Halle 2'])
ws.append(['LTM 1130-5.1 (SO-FB 2044)',None,D(2025,12,1),D(2026,6,30),None,None,None,None])
ws.append(['050 Liebherr',None,'12.02.26',None,None,'k.A.',None,None])
ws.append([20,None,D(2027,1,5),None,None,None,None,None])
for row in ws.iter_rows(min_row=2):
  for c in row:
    if isinstance(c.value,dt.date): c.number_format='dd.mm.yy'
wb.save('matrix.xlsx')

# 3) Fahrzeugliste mit „entfällt“, Hilfsspalten und Bemerkungen mit Präfix (wie „Prüftermine Krefeld“)
wb=openpyxl.Workbook(); ws=wb.active; ws.title='Fahrzeuge'
ws.append(['Fahrzeugliste – Prüftermine'])
ws.append(['Die ID ist maßgeblich'])
ws.append(['ID','Fahrzeug','Fahrzeugart','Kennzeichen','HU (TÜV)','SP','UVV SK','UVV SV','UVV zuletzt durch','Bemerkung','Nächste Fälligkeit','Status','Start HU (TÜV)','Start SP'])
ws.append(['1030','LTM 1090','Kran','SO-FB 2030',D(2027,7,1),D(2027,1,1),'entfällt',D(2027,11,10),'Werkstattleiter','HU: Rep.; UVV SV: Prüfer Schmidt',D(2027,1,1),'OK',D(2027,7,1),D(2027,1,1)])
ws.append(['240','LKW','LKW','SO-FB 240',D(2027,3,1),'entfällt','entfällt','entfällt',None,None,D(2027,3,1),'OK',D(2027,3,1),'entfällt'])
ws.append(['553','Auflieger','Anhänger','SO-FB 1553',D(2027,3,1),None,None,None,None,None,None,None,None,None])
for row in ws.iter_rows(min_row=4):
  for c in row:
    if isinstance(c.value,dt.date): c.number_format='DD.MM.YYYY'
wb.save('prueffristen-fahrzeugliste.xlsx')
