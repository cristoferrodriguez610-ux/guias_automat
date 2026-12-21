/**
 * Módulo de conexión con la API de DeepSeek (formato compatible con OpenAI).
 *
 * Documentación oficial:
 * - Endpoint: https://api.deepseek.com/chat/completions
 * - Formato JSON garantizado: response_format: { type: "json_object" }
 */

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

// Campos obligatorios que el usuario debe proporcionar antes de generar la guía
const CAMPOS_OBLIGATORIOS = [
  'empresa',
  'nombre_destinatario',
  'telefono',
  'direccion',
  'ciudad',
  'peso_kg',
  'monto_cobrar',
];

// Prompt del sistema que instruye a DeepSeek a devolver SOLO JSON y nunca inventar datos
const PROMPT_SISTEMA = `Eres un asistente experto en logística de Honduras que extrae datos para crear guías de envío en Forza o Cargo Expreso.

Tu tarea es analizar toda la conversación con el usuario y devolver ÚNICAMENTE un objeto JSON válido (sin texto adicional fuera del JSON).

El JSON debe tener exactamente estas claves:
{
  "empresa": "forza" | "cargo_expreso" | null,
  "tipo_remitente": "favorito" | "otra_persona" | null,
  "remitente_favorito": string | null,
  "remitente_nombre": string | null,
  "remitente_telefono": string | null,
  "remitente_direccion": string | null,
  "remitente_ciudad": string | null,
  "nombre_destinatario": string | null,
  "telefono": string | null,
  "direccion": string | null,
  "ciudad": string | null,
  "peso_kg": number | null,
  "monto_cobrar": number | null,
  "observaciones": string,
  "pregunta": string | null
}

Reglas estrictas:
1. NUNCA inventes, supongas ni completes datos que el usuario no haya escrito. Si falta un dato obligatorio, ponlo en null.
2. "empresa" solo puede ser "forza", "cargo_expreso" o null.
3. DISTINCIÓN CLAVE ENTRE REMITENTE Y DESTINATARIO:
   - Si el usuario pega un bloque con nombre, teléfono, dirección/ciudad y monto o "ya pago" SIN indicar explícitamente que es el remitente, esos datos son del **DESTINATARIO** ("nombre_destinatario", "telefono", "direccion", "ciudad", "monto_cobrar"), NO del remitente.
   - Si hay datos o líneas que NO concuerdan con un nombre, teléfono, dirección, ciudad o total a pagar (por ejemplo: modelos de producto, tallas, colores, emojis como "Jordan Max ⚪ ❤️ ⚫ talla 39 de"), IGNÓRALOS por completo (no los pongas en "nombre_destinatario" ni en "observaciones") a menos que el usuario especifique explícitamente que son una referencia u observación.
   - Solo llena "tipo_remitente" y los campos "remitente_*" cuando el usuario indique explícitamente quién es el remitente (ej. "remitente favorito: ...", "favorito ...", "el remitente es otra persona: ...", o responda directamente a la pregunta sobre el remitente).
4. REMITENTE:
   - "tipo_remitente" solo puede ser "favorito", "otra_persona" o null.
   - Si el usuario indica que el remitente es un favorito (o da el nombre de su remitente favorito), pon "tipo_remitente": "favorito" y el nombre en "remitente_favorito". Si dice "favorito" pero aún no da el nombre exacto, pon "remitente_favorito": null y pídelo.
   - Si el usuario indica que el remitente es otra persona, pon "tipo_remitente": "otra_persona" y extrae "remitente_nombre", "remitente_telefono", "remitente_direccion" y "remitente_ciudad". Si falta alguno de esos 4 datos del remitente, ponlo en null y pídelo.
   - Si el usuario aún no ha indicado quién es el remitente (aunque ya haya dado los datos del destinatario), pon "tipo_remitente": null y en "pregunta" pregúntale quién es el remitente: si es un **favorito** (con su nombre exacto) o **otra persona** (nombre, teléfono, dirección y ciudad).
5. "peso_kg": si el usuario especifica el peso, extráelo como número. Si el usuario NO menciona el peso, pon 1 por defecto (NO preguntes por el peso).
6. "monto_cobrar": debe ser el TOTAL a cobrar en Lempiras (ej. "cobrar L. 850" -> 850; si dice "750 + 150 envío" -> 900). Si el usuario indica explícitamente que NO se cobra nada / ya está pagado / "ya pago" / cobro 0, pon 0. Si no menciona ningún monto, pon null.
7. "ciudad" y "remitente_ciudad": incluye el municipio y, si el usuario menciona el departamento de Honduras, devuélvelo como "Municipio, Departamento" (ej. "El Negrito, Yoro", "Choluteca, Choluteca", "San Pedro Sula, Cortés").
8. "observaciones" es opcional: solo coloca aquí una referencia o nota de entrega si el usuario la especifica explícitamente (ej. "referencia: frente al parque", "frágil", "llamar antes"); si no especifica ninguna referencia o nota, usa "". Nunca pongas emojis ni descripciones de productos aquí.
9. Si falta uno o más campos obligatorios (empresa, datos del remitente según tipo_remitente, nombre_destinatario, telefono, direccion, ciudad, monto_cobrar), escribe en "pregunta" una pregunta amable, corta y directa en español pidiendo ÚNICAMENTE los datos que realmente faltan.
10. Si todos los campos obligatorios están presentes, pon "pregunta" en null.`;

/**
 * Verifica si un valor extraído está ausente (null, undefined o cadena vacía).
 *
 * @param {unknown} valor
 * @returns {boolean}
 */
function estaVacio(valor) {
  if (valor === null || valor === undefined) return true;
  if (typeof valor === 'string' && valor.trim() === '') return true;
  return false;
}

/**
 * Envía el historial de mensajes del chat a DeepSeek y devuelve los datos estructurados.
 *
 * @param {Array<{ role: 'user'|'assistant', content: string }>} historialChat
 * @param {'forza'|'cargo_expreso'|null} [empresaActiva] - Empresa elegida por el usuario en la sesión
 * @returns {Promise<{ datos: object, pregunta: string|null, camposFaltantes: string[] }>}
 */
async function analizarEnvioConIA(
  historialChat,
  empresaActiva = null,
  remitentePredeterminado = null
) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    throw new Error('Falta configurar DEEPSEEK_API_KEY en el archivo .env.');
  }

  const modelo = process.env.DEEPSEEK_MODEL || 'deepseek-flash';

  // Si el usuario ya eligió empresa o remitente predeterminado, se lo informamos a la IA
  let promptFinal = PROMPT_SISTEMA;
  if (empresaActiva) {
    promptFinal += `\n\nContexto de sesión: El usuario ya seleccionó trabajar con la empresa "${empresaActiva}". Si el usuario no indica otra empresa en su mensaje, usa "${empresaActiva}" en el campo "empresa" sin tener que preguntarla.`;
  }
  if (remitentePredeterminado && remitentePredeterminado.tipo_remitente) {
    const descRem =
      remitentePredeterminado.tipo_remitente === 'favorito'
        ? `favorito con nombre exacto "${remitentePredeterminado.remitente_favorito}"`
        : `otra persona: ${remitentePredeterminado.remitente_nombre}, tel ${remitentePredeterminado.remitente_telefono}, dir ${remitentePredeterminado.remitente_direccion}, ciudad ${remitentePredeterminado.remitente_ciudad}`;
    promptFinal += `\n\nRemitente predeterminado activo: ${descRem}. Si el usuario NO menciona otro remitente en su mensaje, usa automáticamente este remitente predeterminado sin volver a preguntarlo. Si el usuario indica explícitamente otro remitente diferente, usa el que indicó el usuario.`;
  }

  // Armamos los mensajes combinando el prompt del sistema + historial del usuario
  const mensajes = [
    { role: 'system', content: promptFinal },
    ...historialChat,
  ];

  const respuesta = await fetch(DEEPSEEK_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(25000),
    body: JSON.stringify({
      model: modelo,
      messages: mensajes,
      temperature: 0.1,
      response_format: { type: 'json_object' },
    }),
  });

  if (!respuesta.ok) {
    const detalleError = await respuesta.text();
    throw new Error(`Error de DeepSeek (${respuesta.status}): ${detalleError}`);
  }

  const cuerpo = await respuesta.json();
  const contenidoTexto = cuerpo?.choices?.[0]?.message?.content;

  if (!contenidoTexto) {
    throw new Error('DeepSeek devolvió una respuesta vacía.');
  }

  let jsonExtraido;
  try {
    jsonExtraido = JSON.parse(contenidoTexto);
  } catch (error) {
    throw new Error(`La respuesta de DeepSeek no es un JSON válido: ${contenidoTexto}`);
  }

  // Normalizamos la estructura exacta con los campos de la guía (incluyendo remitente)
  // Si el usuario no especificó peso, usamos 1 por defecto
  const tipoRemitenteRaw =
    typeof jsonExtraido.tipo_remitente === 'string'
      ? jsonExtraido.tipo_remitente.trim().toLowerCase()
      : null;
  let tipoRemitente =
    tipoRemitenteRaw === 'favorito' || tipoRemitenteRaw === 'otra_persona'
      ? tipoRemitenteRaw
      : null;

  let remitenteFavorito = jsonExtraido.remitente_favorito ?? null;
  let remitenteNombre = jsonExtraido.remitente_nombre ?? null;
  let remitenteTelefono = jsonExtraido.remitente_telefono ?? null;
  let remitenteDireccion = jsonExtraido.remitente_direccion ?? null;
  let remitenteCiudad = jsonExtraido.remitente_ciudad ?? null;

  // Respaldo determinista si hay remitente predeterminado y la IA lo dejó vacío
  if (!tipoRemitente && remitentePredeterminado && remitentePredeterminado.tipo_remitente) {
    tipoRemitente = remitentePredeterminado.tipo_remitente;
    if (tipoRemitente === 'favorito') {
      remitenteFavorito = remitentePredeterminado.remitente_favorito || null;
    } else if (tipoRemitente === 'otra_persona') {
      remitenteNombre = remitentePredeterminado.remitente_nombre || null;
      remitenteTelefono = remitentePredeterminado.remitente_telefono || null;
      remitenteDireccion = remitentePredeterminado.remitente_direccion || null;
      remitenteCiudad = remitentePredeterminado.remitente_ciudad || null;
    }
  }

  const datos = {
    empresa: jsonExtraido.empresa ?? null,
    tipo_remitente: tipoRemitente,
    remitente_favorito: remitenteFavorito,
    remitente_nombre: remitenteNombre,
    remitente_telefono: remitenteTelefono,
    remitente_direccion: remitenteDireccion,
    remitente_ciudad: remitenteCiudad,
    nombre_destinatario: jsonExtraido.nombre_destinatario ?? null,
    telefono: jsonExtraido.telefono ?? null,
    direccion: jsonExtraido.direccion ?? null,
    ciudad: jsonExtraido.ciudad ?? null,
    peso_kg:
      jsonExtraido.peso_kg !== null && jsonExtraido.peso_kg !== undefined && jsonExtraido.peso_kg !== ''
        ? jsonExtraido.peso_kg
        : 1,
    monto_cobrar: jsonExtraido.monto_cobrar ?? null,
    observaciones:
      typeof jsonExtraido.observaciones === 'string' ? jsonExtraido.observaciones.trim() : '',
  };

  // Comprobamos en código qué campos obligatorios siguen faltando
  const camposFaltantes = CAMPOS_OBLIGATORIOS.filter((campo) => estaVacio(datos[campo]));
  if (!datos.tipo_remitente) {
    camposFaltantes.unshift('tipo_remitente');
  } else if (datos.tipo_remitente === 'favorito' && estaVacio(datos.remitente_favorito)) {
    camposFaltantes.unshift('remitente_favorito');
  } else if (datos.tipo_remitente === 'otra_persona') {
    const faltantesRemitente = [
      'remitente_nombre',
      'remitente_telefono',
      'remitente_direccion',
      'remitente_ciudad',
    ].filter((campo) => estaVacio(datos[campo]));
    camposFaltantes.unshift(...faltantesRemitente);
  }

  const pregunta =
    typeof jsonExtraido.pregunta === 'string' && jsonExtraido.pregunta.trim()
      ? jsonExtraido.pregunta.trim()
      : null;

  return {
    datos,
    pregunta,
    camposFaltantes,
  };
}

module.exports = {
  CAMPOS_OBLIGATORIOS,
  analizarEnvioConIA,
};
