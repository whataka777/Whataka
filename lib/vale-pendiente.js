'use strict';

// Un vale firmado que nunca llegó a la cadena (sin gas, wallet cerrada) no
// puede costar unidades. Mientras siga vigente se devuelve el mismo; cuando
// caduca, se liberan las unidades que había reservado.
function valeVigente(entry, ahora) {
  if (!entry || !entry.vale) return null;
  const limite = Number(entry.vale.deadline);
  if (!Number.isFinite(limite)) return null;
  return limite >= ahora ? entry.vale : null;
}

function liberarReservadas(entry) {
  if (!entry || !entry.vale) return false;
  const units = entry.vale.units || {};
  for (const clave of ['relay', 'uptime', 'call']) {
    const devolver = BigInt(units[clave] || 0);
    const actual = entry.claimed[clave] || 0n;
    entry.claimed[clave] = actual > devolver ? actual - devolver : 0n;
  }
  entry.vale = null;
  return true;
}

// Cobrar cuesta gas. Por debajo del mínimo el vale se queda pendiente en vez
// de gastar una comisión por unas migajas.
function faltaParaMinimo(premioWei, minimoWei) {
  const premio = BigInt(premioWei);
  const minimo = BigInt(minimoWei);
  if (minimo <= 0n || premio >= minimo) return 0n;
  return minimo - premio;
}

module.exports = { valeVigente, liberarReservadas, faltaParaMinimo };
