/**
 * Módulo de validaciones en código para los datos de una guía de envío.
 *
 * IMPORTANTE: Estas reglas se ejecutan en nuestro servidor (no en la IA),
 * para asegurar que ningún dato inválido llegue a guardarse o enviarse.
 */

// Empresas de envío válidas en esta aplicación
const EMPRESAS_VALIDAS = ['forza', 'cargo_expreso'];
const TIPOS_REMITENTE_VALIDOS = ['favorito', 'otra_persona'];

function normalizarTipoRemitente(tipo) {
  if (typeof tipo !== 'string') return null;
  const limpio = tipo.trim().toLowerCase().replace(/\s+/g, '_');
  if (limpio === 'favorito') return 'favorito';
  if (limpio === 'otra_persona' || limpio === 'otrapersona' || limpio === 'otra') {
    return 'otra_persona';
  }
  return null;
}

/**
 * Normaliza y valida un número de teléfono de Honduras.
 * Acepta formatos como: "9999-0000", "99990000", "+504 9999-0000", "50499990000".
 * En Honduras los teléfonos tienen 8 dígitos y empiezan con 2, 3, 7, 8 o 9.
 *
 * @param {string|number} telefono - Teléfono recibido
 * @returns {string|null} Teléfono formateado como "XXXX-XXXX" o null si es inválido
 */
function normalizarTelefonoHN(telefono) {
  if (telefono === null || telefono === undefined) return null;

  // Convertimos a texto y quitamos todo lo que no sea dígito (espacios, guiones, paréntesis, +)
  let digitos = String(telefono).replace(/\D/g, '');

  // Si trae el código de país 504 al inicio y quedan 8 dígitos después, lo quitamos
  if (digitos.length === 11 && digitos.startsWith('504')) {
    digitos = digitos.slice(3);
  }

  // Validamos exactamente 8 dígitos iniciando en 2 (fijo) o 3, 7, 8, 9 (celular)
  if (!/^[23789]\d{7}$/.test(digitos)) {
    return null;
  }

  // Devolvemos en formato legible: 9999-0000
  return `${digitos.slice(0, 4)}-${digitos.slice(4)}`;
}

/**
 * Normaliza el nombre de la empresa de envíos.
 *
 * @param {string} empresa - Nombre recibido
 * @returns {'forza'|'cargo_expreso'|null}
 */
function normalizarEmpresa(empresa) {
  if (typeof empresa !== 'string') return null;

  const limpia = empresa.trim().toLowerCase().replace(/\s+/g, ' ');
  if (limpia === 'forza') return 'forza';
  if (limpia === 'cargo_expreso' || limpia === 'cargo expreso') return 'cargo_expreso';

  return null;
}

/**
 * Convierte un valor a número válido sin aceptar cadenas vacías o NaN.
 *
 * @param {unknown} valor
 * @returns {number|null}
 */
function parsearNumero(valor) {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === 'string') {
    const limpio = valor.trim();
    if (!limpio) return null;
    const numero = Number(limpio);
    return Number.isFinite(numero) ? numero : null;
  }
  if (typeof valor === 'number') {
    return Number.isFinite(valor) ? valor : null;
  }
  return null;
}

/**
 * Limpia un texto y verifica si contiene información.
 *
 * @param {unknown} valor
 * @returns {string}
 */
function limpiarTexto(valor) {
  if (valor === null || valor === undefined) return '';
  return String(valor).trim();
}

/**
 * Valida todos los campos de una guía de envío.
 *
 * @param {object} datos - Objeto con los 8 campos de la guía
 * @returns {{ valido: boolean, errores: string[], datosLimpios: object }}
 */
function validarGuia(datos) {
  const errores = [];
  const origen = datos && typeof datos === 'object' ? datos : {};

  // 1. Empresa (forza o cargo_expreso)
  const empresa = normalizarEmpresa(origen.empresa);
  if (!empresa) {
    errores.push('La empresa debe ser "Forza" o "Cargo Expreso".');
  }

  // 1b. Remitente (favorito u otra_persona)
  const tipoRemitente = normalizarTipoRemitente(origen.tipo_remitente);
  const remitenteFavorito = limpiarTexto(origen.remitente_favorito);
  const remitenteNombre = limpiarTexto(origen.remitente_nombre);
  const remitenteTelefono = normalizarTelefonoHN(origen.remitente_telefono);
  const remitenteDireccion = limpiarTexto(origen.remitente_direccion);
  const remitenteCiudad = limpiarTexto(origen.remitente_ciudad);

  if (!tipoRemitente) {
    errores.push('Debes indicar si el remitente es un favorito o una otra persona.');
  } else if (tipoRemitente === 'favorito') {
    if (remitenteFavorito.length < 2) {
      errores.push('El nombre del remitente favorito es obligatorio.');
    }
  } else if (tipoRemitente === 'otra_persona') {
    if (remitenteNombre.length < 2) {
      errores.push('El nombre del remitente es obligatorio (mínimo 2 caracteres).');
    }
    if (!remitenteTelefono) {
      errores.push(
        'El teléfono del remitente debe tener un formato válido de Honduras (8 dígitos iniciando con 2, 3, 7, 8 o 9).'
      );
    }
    if (!remitenteDireccion) {
      errores.push('La dirección del remitente no puede estar vacía.');
    }
    if (!remitenteCiudad) {
      errores.push('La ciudad del remitente no puede estar vacía.');
    }
  }

  // 2. Nombre del destinatario (obligatorio, mínimo 2 caracteres)
  const nombreDestinatario = limpiarTexto(origen.nombre_destinatario);
  if (nombreDestinatario.length < 2) {
    errores.push('El nombre del destinatario es obligatorio (mínimo 2 caracteres).');
  }

  // 3. Teléfono con formato válido de Honduras
  const telefono = normalizarTelefonoHN(origen.telefono);
  if (!telefono) {
    errores.push(
      'El teléfono debe tener un formato válido de Honduras (8 dígitos iniciando con 2, 3, 7, 8 o 9, ej. 9999-0000).'
    );
  }

  // 4. Dirección (obligatoria)
  const direccion = limpiarTexto(origen.direccion);
  if (!direccion) {
    errores.push('La dirección de entrega no puede estar vacía.');
  }

  // 5. Ciudad (obligatoria)
  const ciudad = limpiarTexto(origen.ciudad);
  if (!ciudad) {
    errores.push('La ciudad no puede estar vacía.');
  }

  // 6. Peso en kilogramos (numérico mayor que 0)
  const pesoKg = parsearNumero(origen.peso_kg);
  if (pesoKg === null || pesoKg <= 0) {
    errores.push('El peso (peso_kg) debe ser un número mayor que 0.');
  }

  // 7. Monto a cobrar (numérico mayor o igual que 0)
  const montoCobrar = parsearNumero(origen.monto_cobrar);
  if (montoCobrar === null || montoCobrar < 0) {
    errores.push('El monto a cobrar (monto_cobrar) debe ser un número mayor o igual a 0.');
  }

  // 8. Observaciones (opcional, siempre texto)
  const observaciones = limpiarTexto(origen.observaciones);

  return {
    valido: errores.length === 0,
    errores,
    datosLimpios: {
      empresa: empresa || '',
      tipo_remitente: tipoRemitente || '',
      remitente_favorito: tipoRemitente === 'favorito' ? remitenteFavorito : '',
      remitente_nombre: tipoRemitente === 'otra_persona' ? remitenteNombre : '',
      remitente_telefono: tipoRemitente === 'otra_persona' ? remitenteTelefono || '' : '',
      remitente_direccion: tipoRemitente === 'otra_persona' ? remitenteDireccion : '',
      remitente_ciudad: tipoRemitente === 'otra_persona' ? remitenteCiudad : '',
      nombre_destinatario: nombreDestinatario,
      telefono: telefono || '',
      direccion,
      ciudad,
      peso_kg: pesoKg !== null ? Number(pesoKg.toFixed(2)) : null,
      monto_cobrar: montoCobrar !== null ? Number(montoCobrar.toFixed(2)) : null,
      observaciones,
    },
  };
}

module.exports = {
  EMPRESAS_VALIDAS,
  TIPOS_REMITENTE_VALIDOS,
  normalizarTelefonoHN,
  normalizarEmpresa,
  normalizarTipoRemitente,
  validarGuia,
};
