// Persistencia del estado del relé en un archivo JSON.
//
// El plan gratuito de Render borra el disco en cada despliegue, así que esto
// solo conserva datos si el proceso se reinicia sobre el mismo volumen. Para
// producción hace falta un disco persistente (Render de pago) o un relé
// autoalojado con un volumen de Docker. El archivo no contiene mensajes en
// claro: los sobres del buzón siguen cifrados y no se guardan aquí.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const VERSION = 1;
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const ARCHIVO = path.join(DATA_DIR, 'relay-state.json');

function cargar() {
  try {
    const data = JSON.parse(fs.readFileSync(ARCHIVO, 'utf8'));
    if (!data || data.version !== VERSION || !data.estado) return null;
    return data.estado;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn('No se pudo cargar el estado persistido:', err.message);
    }
    return null;
  }
}

function guardar(estado) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const temporal = `${ARCHIVO}.tmp`;
    fs.writeFileSync(temporal, JSON.stringify({
      version: VERSION,
      guardadoAt: new Date().toISOString(),
      estado,
    }), 'utf8');
    fs.renameSync(temporal, ARCHIVO);
    return true;
  } catch (err) {
    console.warn('No se pudo guardar el estado del relé:', err.message);
    return false;
  }
}

let timer = null;
let obtenerEstado = null;

function programar(fn, ms = 1500) {
  if (typeof fn === 'function') obtenerEstado = fn;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    if (obtenerEstado) guardar(obtenerEstado());
  }, ms);
  if (timer.unref) timer.unref();
}

function guardarAhora() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  return obtenerEstado ? guardar(obtenerEstado()) : false;
}

function info() {
  return { archivo: ARCHIVO, dir: DATA_DIR, existe: fs.existsSync(ARCHIVO) };
}

module.exports = { cargar, guardar, programar, guardarAhora, info, ARCHIVO, DATA_DIR };
