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
3. "peso_kg": si el usuario especifica el peso, extráelo como número. Si el usuario NO menciona el peso, pon 1 por defecto (NO preguntes por el peso).
4. "monto_cobrar": debe ser el TOTAL a cobrar en Lempiras (ej. "cobrar L. 850" -> 850; si dice "750 + 150 envío" -> 900). Si el usuario indica explícitamente que NO se cobra nada / ya está pagado / cobro 0, pon 0. Si no menciona ningún monto, pon null.
5. "ciudad": incluye el municipio y, si el usuario menciona el departamento de Honduras, devuélvelo como "Municipio, Departamento" (ej. "El Negrito, Yoro", "San Pedro Sula, Cortés").
6. "observaciones" es opcional: si el usuario agrega notas (ej. "frágil", "llamar antes"), ponlas aquí; si no hay notas, usa "".
7. Si falta uno o más de estos campos obligatorios (empresa, nombre_destinatario, telefono, direccion, ciudad, monto_cobrar), escribe en "pregunta" una pregunta amable, corta y directa en español pidiendo exactamente los datos que faltan.
8. Si todos los campos obligatorios están presentes, pon "pregunta" en null.`;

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
async function analizarEnvioConIA(historialChat, empresaActiva = null) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    throw new Error('Falta configurar DEEPSEEK_API_KEY en el archivo .env.');
  }

  const modelo = process.env.DEEPSEEK_MODEL || 'deepseek-flash';

  // Si el usuario ya eligió empresa al iniciar sesión, se la informamos a la IA como valor por defecto
  const promptFinal = empresaActiva
    ? `${PROMPT_SISTEMA}\n\nContexto de sesión: El usuario ya seleccionó trabajar con la empresa "${empresaActiva}". Si el usuario no indica otra empresa en su mensaje, usa "${empresaActiva}" en el campo "empresa" sin tener que preguntarla.`
    : PROMPT_SISTEMA;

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

  // Normalizamos la estructura exacta con los 8 campos de la guía
  // Si el usuario no especificó peso, usamos 1 por defecto
  const datos = {
    empresa: jsonExtraido.empresa ?? null,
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
