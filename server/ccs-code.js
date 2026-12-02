// Fehlercodes der Grove-Kransteuerung CCS: „6415.2.30.52“ (eigene Datei wegen gegenseitiger Importe).
export const CCS_SOURCE = /(?<![0-9A-Za-z.])\d{4}\.\d{1,2}\.\d{1,3}\.\d{1,3}(?![0-9A-Za-z]|\.\d)/g;
export const CCS_ONE = /^(\d{4})\.(\d{1,2})\.(\d{1,3})\.(\d{1,3})$/;
