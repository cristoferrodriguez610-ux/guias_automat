/**
 * Módulo de almacenamiento local para las guías confirmadas (guias.json).
 *
 * Aislamiento por usuario:
 * - Cada guía guarda el campo "propietario" (username de quien la creó).
 * - Cada persona solo ve sus propias guías y la protección contra duplicados
 *   se aplica únicamente dentro de las guías de ese mismo usuario.
 */

const fs = require('fs');
const path = require('path');

const RUTA_ARCHIVO_GUIAS = path.join(__dirname, '..', '..', 'guias.json');

function leerTodasLasGuias() {
  try {
    if (!fs.existsSync(RUTA_ARCHIVO_GUIAS)) {
      return [];
    }

    const contenido = fs.readFileSync(RUTA_ARCHIVO_GUIAS, 'utf-8').trim();
    if (!contenido) {
      return [];
    }

    const guias = JSON.parse(contenido);
    return Array.isArray(guias) ? guias : [];
  } catch (error) {
    console.error('Error al leer guias.json:', error.message);
    return [];
  }
}

/**
 * Devuelve las guías pertenecientes a un usuario específico.
 * Si no se pasa propietario, devuelve todas (uso interno/admin).
 */
function obtenerGuias(propietario = null) {
  const todas = leerTodasLasGuias();
  if (!propietario) return todas;
  return todas.filter((g) => g.propietario === propietario);
}

/**
 * Verifica si el mismo usuario ya creó una guía con el mismo teléfono y monto
 * en los últimos X minutos, para evitar duplicados accidentales.
 */
function buscarDuplicadoReciente(telefono, montoCobrar, minutosVentana = 10, propietario = null) {
  const guias = obtenerGuias(propietario);
  const ahoraMs = Date.now();
  const limiteMs = minutosVentana * 60 * 1000;
  const telefonoLimpio = String(telefono || '').replace(/\D/g, '');
  const montoNumerico = Number(montoCobrar);

  for (const guia of guias) {
    const fechaMs = Date.parse(guia.fecha);
    if (!Number.isFinite(fechaMs) || ahoraMs - fechaMs > limiteMs) {
      continue;
    }

    const d = guia.datos || {};
    const telGuia = String(d.telefono || '').replace(/\D/g, '');
    const montoGuia = Number(d.monto_cobrar);

    if (telGuia === telefonoLimpio && montoGuia === montoNumerico) {
      return guia;
    }
  }

  return null;
}

/**
 * Guarda una nueva guía confirmada al inicio de guias.json asociada a su propietario.
 */
function guardarGuia(datosValidados, extras = {}) {
  const guiasActuales = leerTodasLasGuias();

  const nuevaGuia = {
    id: extras.numero_transaccion || `G-${Date.now()}`,
    propietario: extras.propietario || 'admin',
    fecha: new Date().toISOString(),
    estado: extras.estado || 'simulada',
    datos: datosValidados,
  };

  if (extras.numero_transaccion) {
    nuevaGuia.numero_transaccion = extras.numero_transaccion;
  }
  if (extras.archivo_guia) {
    nuevaGuia.archivo_guia = extras.archivo_guia;
  }
  if (extras.captura) {
    nuevaGuia.captura = extras.captura;
  }

  guiasActuales.unshift(nuevaGuia);
  fs.writeFileSync(RUTA_ARCHIVO_GUIAS, JSON.stringify(guiasActuales, null, 2), 'utf-8');

  return nuevaGuia;
}

module.exports = {
  RUTA_ARCHIVO_GUIAS,
  obtenerGuias,
  buscarDuplicadoReciente,
  guardarGuia,
};
