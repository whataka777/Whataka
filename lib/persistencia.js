// Persistencia del estado del relé.
//
// Dos destinos:
//   1. Upstash Redis por REST, si están UPSTASH_REDIS_REST_URL y
//      UPSTASH_REDIS_REST_TOKEN. Es el único que sobrevive a un despliegue o a
//      que Render duerma el servicio: el disco del plan gratuito se borra.
//   2. Un archivo JSON local, como respaldo y para desarrollo.
// El archivo se escribe siempre (es barato y sirve de caché); el remoto solo si
// está configurado, y como mucho una vez cada STATE_REMOTE_MIN_MS para no
// agotar el plan gratuito de Upstash.
//
// El archivo no contiene mensajes en claro: los sobres del buzón siguen
// cifrados y no se guardan aquí.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const VERSION = 1;
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const ARCHIVO = path.join(DATA_DIR, 'relay-state.json');

const CLAVE_REMOTA = process.env.STATE_KEY || 'whataka:relay-state';
const REMOTO_MIN_MS = Number(process.env.STATE_REMOTE_MIN_MS || 30000);

function remotoConfig() {
  const url = String(process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
  const token = String(process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return null;
  return { url, token, clave: CLAVE_REMOTA };
}

function hayRemoto() {
  return Boolean(remotoConfig());
}

function envolver(estado) {
  return JSON.stringify({ version: VERSION, guardadoAt: new Date().toISOString(), estado });
}

function desenvolver(texto) {
  try {
    const datos = JSON.parse(texto);
    if (!datos || datos.version !== VERSION || !datos.estado) return null;
    return datos.estado;
  } catch {
    return null;
  }
}

async function comandoRemoto(comando) {
  const cfg = remotoConfig();
  if (!cfg) return null;
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(comando),
    signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
  });
  if (!res.ok) throw new Error(`Upstash respondió ${res.status}`);
  const datos = await res.json();
  if (datos && datos.error) throw new Error(String(datos.error));
  return datos ? datos.result : null;
}

async function cargarRemoto() {
  if (!hayRemoto()) return null;
  try {
    const texto = await comandoRemoto(['GET', CLAVE_REMOTA]);
    if (!texto) return null;
    const estado = desenvolver(texto);
    if (!estado) {
      console.warn('El estado remoto no tiene el formato esperado; se ignora');
      return null;
    }
    return estado;
  } catch (err) {
    console.warn('No se pudo leer el estado remoto:', err.message);
    return null;
  }
}

async function guardarRemoto(estado) {
  if (!hayRemoto()) return false;
  try {
    const resultado = await comandoRemoto(['SET', CLAVE_REMOTA, envolver(estado)]);
    return resultado === 'OK';
  } catch (err) {
    console.warn('No se pudo guardar el estado remoto:', err.message);
    return false;
  }
}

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
    fs.writeFileSync(temporal, envolver(estado), 'utf8');
    fs.renameSync(temporal, ARCHIVO);
    return true;
  } catch (err) {
    console.warn('No se pudo guardar el estado del relé:', err.message);
    return false;
  }
}

// El remoto manda: si responde, se copia al archivo para tener algo con qué
// arrancar cuando la red falle.
async function cargarInicial() {
  const remoto = await cargarRemoto();
  if (remoto) {
    guardar(remoto);
    return remoto;
  }
  return cargar();
}

let timer = null;
let obtenerEstado = null;
let remotoTimer = null;
let remotoPendiente = null;
let remotoUltimo = 0;

// El plan gratuito de Upstash da 10.000 comandos al día: escribir cada 5 s lo
// agotaría, así que el remoto se escribe como mucho cada REMOTO_MIN_MS y
// siempre con el estado más reciente.
function programarRemoto(estado) {
  if (!hayRemoto() || !estado) return;
  remotoPendiente = estado;
  if (remotoTimer) return;
  const espera = Math.max(0, REMOTO_MIN_MS - (Date.now() - remotoUltimo));
  remotoTimer = setTimeout(() => {
    remotoTimer = null;
    const enviar = remotoPendiente;
    remotoPendiente = null;
    remotoUltimo = Date.now();
    guardarRemoto(enviar).catch(() => {});
  }, espera);
  if (remotoTimer.unref) remotoTimer.unref();
}

function programar(fn, ms = 1500) {
  if (typeof fn === 'function') obtenerEstado = fn;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    if (obtenerEstado) {
      const estado = obtenerEstado();
      guardar(estado);
      programarRemoto(estado);
    }
  }, ms);
  if (timer.unref) timer.unref();
}

function guardarAhora() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!obtenerEstado) return false;
  const estado = obtenerEstado();
  guardar(estado);
  programarRemoto(estado);
  return true;
}

// Guardado de cierre: se espera al remoto, porque el proceso va a terminar y
// una escritura en vuelo se perdería.
async function volcar() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (remotoTimer) {
    clearTimeout(remotoTimer);
    remotoTimer = null;
  }
  if (!obtenerEstado) return false;
  const estado = obtenerEstado();
  guardar(estado);
  const pendiente = remotoPendiente;
  remotoPendiente = null;
  return guardarRemoto(pendiente || estado);
}

function info() {
  return {
    archivo: ARCHIVO,
    dir: DATA_DIR,
    existe: fs.existsSync(ARCHIVO),
    remota: hayRemoto(),
    claveRemota: hayRemoto() ? CLAVE_REMOTA : null,
  };
}

module.exports = {
  cargar,
  cargarInicial,
  cargarRemoto,
  guardar,
  guardarRemoto,
  programar,
  guardarAhora,
  volcar,
  info,
  hayRemoto,
  ARCHIVO,
  DATA_DIR,
  CLAVE_REMOTA,
};
