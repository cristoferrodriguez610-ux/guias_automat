/**
 * Frontend de "Guías autónomas" (Multi-usuario seguro · Fase 2).
 */

// 3 pantallas principales
const vistaLogin = document.getElementById('vista-login');
const vistaPortal = document.getElementById('vista-portal');
const vistaApp = document.getElementById('vista-app');

// Login personal
const formLogin = document.getElementById('form-login');
const inputUsername = document.getElementById('input-username');
const inputPassword = document.getElementById('input-password');
const loginError = document.getElementById('login-error');
const btnLogin = document.getElementById('btn-login');

// Selección de empresa y credenciales
const portalSaludoUsuario = document.getElementById('portal-saludo-usuario');
const btnPortalSalir = document.getElementById('btn-portal-salir');
const btnPortalIrAdmin = document.getElementById('btn-portal-ir-admin');
const botonesEmpresa = document.querySelectorAll('.empresa-opcion');
const formPortal = document.getElementById('form-portal');
const bloqueCredencialesCargo = document.getElementById('bloque-credenciales-cargo');
const bloqueInfoForza = document.getElementById('bloque-info-forza');
const inputPortalUsuario = document.getElementById('portal-usuario');
const inputPortalClave = document.getElementById('portal-clave');
const inputPortalModoPrueba = document.getElementById('portal-modo-prueba');
const portalError = document.getElementById('portal-error');
const btnPortalContinuar = document.getElementById('btn-portal-continuar');

// Barra superior y pestañas
const topbarEstadoPortal = document.getElementById('topbar-estado-portal');
const btnCambiarEmpresa = document.getElementById('btn-cambiar-empresa');
const btnNuevoEnvio = document.getElementById('btn-nuevo-envio');
const btnSalir = document.getElementById('btn-salir');

const tabChat = document.getElementById('tab-chat');
const tabHistorial = document.getElementById('tab-historial');
const tabAdmin = document.getElementById('tab-admin');
const pantallaChat = document.getElementById('pantalla-chat');
const pantallaHistorial = document.getElementById('pantalla-historial');
const pantallaAdmin = document.getElementById('pantalla-admin');

// Chat e Historial
const listaMensajes = document.getElementById('lista-mensajes');
const formChat = document.getElementById('form-chat');
const inputMensaje = document.getElementById('input-mensaje');
const btnEnviar = document.getElementById('btn-enviar');
const chipRemitenteFijo = document.getElementById('chip-remitente-fijo');
const textoRemitenteFijo = document.getElementById('texto-remitente-fijo');
const btnCambiarRemitente = document.getElementById('btn-cambiar-remitente');
const checkAutoConfirmar = document.getElementById('check-auto-confirmar');

const listaHistorial = document.getElementById('lista-historial');
const btnRecargarHistorial = document.getElementById('btn-recargar-historial');
const contadorGuias = document.getElementById('contador-guias');

// Panel Admin de usuarios
const formCrearUsuario = document.getElementById('form-crear-usuario');
const adminNuevoUser = document.getElementById('admin-nuevo-user');
const adminNuevoNombre = document.getElementById('admin-nuevo-nombre');
const adminNuevoPass = document.getElementById('admin-nuevo-pass');
const adminNuevoRol = document.getElementById('admin-nuevo-rol');
const adminError = document.getElementById('admin-error');
const adminExito = document.getElementById('admin-exito');
const listaUsuarios = document.getElementById('lista-usuarios');
const btnRecargarUsuarios = document.getElementById('btn-recargar-usuarios');

let estadoApp = {
  usuario: null,
  portalActivo: null,
  remitenteFijo: null,
  empresaSeleccionadaForm: null,
  defaults: {
    modoPrueba: true,
  },
};

function actualizarBarraRapida() {
  const rem = estadoApp.remitenteFijo;
  if (!rem || !rem.tipo_remitente) {
    chipRemitenteFijo.classList.add('oculto');
    textoRemitenteFijo.textContent = '';
    return;
  }
  const etiqueta =
    rem.tipo_remitente === 'favorito'
      ? `★ Remitente: ${rem.remitente_favorito}`
      : `👤 Remitente: ${rem.remitente_nombre}`;
  textoRemitenteFijo.textContent = etiqueta;
  chipRemitenteFijo.classList.remove('oculto');
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('No se pudo registrar el Service Worker:', err);
    });
  });
}

function nombreEmpresaBonito(empresa) {
  return empresa === 'cargo_expreso' ? 'Cargo Expreso' : 'Forza';
}

function escaparHTML(texto) {
  return String(texto ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function claseBadgeEstado(estado) {
  if (estado === 'creada') return 'badge-creada';
  if (estado === 'prueba') return 'badge-prueba';
  return 'badge-simulada';
}

function esAdmin() {
  return Boolean(estadoApp.usuario && estadoApp.usuario.rol === 'admin');
}

function mostrarPantalla(nombre) {
  vistaLogin.classList.toggle('oculto', nombre !== 'login');
  vistaPortal.classList.toggle('oculto', nombre !== 'portal');
  vistaApp.classList.toggle('oculto', nombre !== 'app');

  tabAdmin.classList.toggle('oculto', !esAdmin());
  btnPortalIrAdmin.classList.toggle('oculto', !esAdmin());

  if (nombre === 'login') {
    listaMensajes.innerHTML = '';
    inputPassword.value = '';
    inputUsername.focus();
  } else if (nombre === 'portal') {
    portalError.classList.add('oculto');
    portalSaludoUsuario.textContent = estadoApp.usuario
      ? `Sesión: ${estadoApp.usuario.nombre} (@${estadoApp.usuario.username}). Ingresa tus credenciales del portal.`
      : 'Ingresa tus credenciales del portal para esta sesión.';

    inputPortalModoPrueba.checked =
      typeof estadoApp.portalActivo?.modoPrueba === 'boolean'
        ? estadoApp.portalActivo.modoPrueba
        : estadoApp.defaults.modoPrueba;

    if (estadoApp.portalActivo?.empresa) {
      seleccionarEmpresaEnFormulario(estadoApp.portalActivo.empresa);
      if (estadoApp.portalActivo.usuario) {
        inputPortalUsuario.value = estadoApp.portalActivo.usuario;
      }
    } else {
      estadoApp.empresaSeleccionadaForm = null;
      botonesEmpresa.forEach((b) => b.classList.remove('seleccionada'));
      formPortal.classList.add('oculto');
    }
  } else if (nombre === 'app') {
    actualizarSubtituloTopbar();
    actualizarBarraRapida();
    if (listaMensajes.children.length === 0) {
      agregarMensajeBienvenida();
    }
    cargarHistorial();
  }
}

function actualizarSubtituloTopbar() {
  const userTag = estadoApp.usuario ? `@${estadoApp.usuario.username}` : '';
  const p = estadoApp.portalActivo;
  if (!p) {
    topbarEstadoPortal.textContent = `${userTag} · Sin empresa`;
    return;
  }
  if (p.empresa === 'cargo_expreso') {
    const modoTexto = p.modoPrueba ? 'Prueba' : 'Real';
    topbarEstadoPortal.textContent = `${userTag} · Cargo Expreso (${modoTexto})`;
  } else {
    const modoTexto = p.modoPrueba ? 'Prueba' : 'Real';
    topbarEstadoPortal.textContent = `${userTag} · Forza (${modoTexto})`;
  }
}

function seleccionarEmpresaEnFormulario(empresa) {
  estadoApp.empresaSeleccionadaForm = empresa;
  portalError.classList.add('oculto');

  botonesEmpresa.forEach((btn) => {
    btn.classList.toggle('seleccionada', btn.dataset.empresa === empresa);
  });

  formPortal.classList.remove('oculto');

  const esCargo = empresa === 'cargo_expreso';
  bloqueCredencialesCargo.classList.toggle('oculto', !esCargo);
  bloqueInfoForza.classList.toggle('oculto', esCargo);

  inputPortalUsuario.required = esCargo;
  inputPortalClave.required = esCargo;

  btnPortalContinuar.textContent = esCargo
    ? 'Guardar credenciales e ir al chat'
    : 'Continuar con Forza al chat';

  if (esCargo) {
    inputPortalUsuario.focus();
  }
}

function cambiarTab(tab) {
  tabChat.classList.toggle('activo', tab === 'chat');
  tabHistorial.classList.toggle('activo', tab === 'historial');
  tabAdmin.classList.toggle('activo', tab === 'admin');

  pantallaChat.classList.toggle('oculto', tab !== 'chat');
  pantallaHistorial.classList.toggle('oculto', tab !== 'historial');
  pantallaAdmin.classList.toggle('oculto', tab !== 'admin');

  if (tab === 'historial') cargarHistorial();
  if (tab === 'admin' && esAdmin()) cargarUsuariosAdmin();
}

function bajarAlFinalChat() {
  listaMensajes.scrollTop = listaMensajes.scrollHeight;
}

function agregarBurbuja(texto, tipo = 'ia') {
  const div = document.createElement('div');
  div.className = 'burbuja';
  if (tipo === 'usuario') div.classList.add('burbuja-usuario');
  else div.classList.add('burbuja-ia');
  if (tipo === 'error') div.classList.add('burbuja-error');
  if (tipo === 'exito') div.classList.add('burbuja-exito');

  div.textContent = texto;
  listaMensajes.appendChild(div);
  bajarAlFinalChat();
  return div;
}

function agregarBurbujaConAdjunto({
  texto,
  tipo = 'exito',
  captura = null,
  archivoGuia = null,
  numeroTransaccion = null,
}) {
  const div = document.createElement('div');
  div.className = 'burbuja burbuja-ia';
  if (tipo === 'error') div.classList.add('burbuja-error');
  if (tipo === 'exito') div.classList.add('burbuja-exito');

  const p = document.createElement('div');
  p.textContent = texto;
  div.appendChild(p);

  const adjunto = document.createElement('div');
  adjunto.className = 'adjunto-box';

  if (archivoGuia) {
    const link = document.createElement('a');
    link.href = archivoGuia;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.download = '';
    link.className = 'btn btn-primario btn-enlace';
    link.textContent = `Descargar guía ${numeroTransaccion || ''}`.trim();
    adjunto.appendChild(link);
  }

  if (captura) {
    const img = document.createElement('img');
    img.src = captura;
    img.alt = 'Captura del portal';
    img.className = 'captura-miniatura';
    adjunto.appendChild(img);

    const link = document.createElement('a');
    link.href = captura;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'btn btn-secundario btn-enlace';
    link.textContent = 'Abrir captura en pantalla completa';
    adjunto.appendChild(link);
  }

  if (adjunto.children.length > 0) {
    div.appendChild(adjunto);
  }

  listaMensajes.appendChild(div);
  bajarAlFinalChat();
  return div;
}

function agregarMensajeBienvenida() {
  const p = estadoApp.portalActivo;
  const empresaTexto = p ? nombreEmpresaBonito(p.empresa) : 'Cargo Expreso o Forza';
  const modoTexto =
    p?.empresa === 'cargo_expreso' || p?.empresa === 'forza'
      ? p.modoPrueba
        ? ' (Modo PRUEBA activo: llena el portal y toma captura sin emitir la guía real).'
        : ' (Modo REAL activo: generará la guía y descargará el archivo).'
      : '';

  agregarBurbuja(
    `Hola ${estadoApp.usuario?.nombre || ''} 👋 Estás trabajando con ${empresaTexto}${modoTexto}\n\nAntes de empezar la guía, ¿quién es el remitente? Dime si es un favorito (con su nombre exacto) o si es otra persona (nombre, teléfono, dirección y ciudad).\n\nTambién puedes pegar de una vez los datos del destinatario. Ejemplo:\n"Remitente favorito: Bayron Daniel elis valladares. Destinatario: Juan Pérez, 9999-0000, Col. Kennedy, Tegucigalpa, cobrar L. 850"`
  );
}

function agregarTarjetaResumen(datosIniciales, { autoConfirmar = false } = {}) {
  let datosActuales = { ...datosIniciales };
  const tarjeta = document.createElement('div');
  tarjeta.className = 'tarjeta-resumen';

  async function monitorearTrabajoEnSegundoPlano(trabajoId, bloqueEstado, datosGuia) {
    const nombreEmp = nombreEmpresaBonito(datosGuia.empresa);

    while (true) {
      await new Promise((r) => setTimeout(r, 1500));
      let res;
      try {
        res = await fetch(`/api/guias/trabajos/${encodeURIComponent(trabajoId)}`);
      } catch (_) {
        continue;
      }

      if (res.status === 401) {
        mostrarPantalla('login');
        return;
      }

      const estado = await res.json().catch(() => null);
      if (!estado || estado.estado === 'procesando') {
        continue;
      }

      if (estado.estado === 'error') {
        bloqueEstado.className = 'texto-error';
        bloqueEstado.textContent = `✗ Error (${datosGuia.nombre_destinatario}): ${estado.error || 'No se pudo completar la guía.'}`;
        agregarBurbujaConAdjunto({
          texto: `Error en ${nombreEmp} (${datosGuia.nombre_destinatario}): ${estado.error || 'No se pudo completar la guía.'}`,
          tipo: 'error',
          captura: estado.captura || null,
        });
        return;
      }

      const guia = estado.guia;
      const detalleForza =
        datosGuia.empresa === 'forza' && guia.costo_envio != null
          ? `\n(Envío Forza: L. ${Number(guia.costo_envio).toFixed(2)} · Monto COD colocado: L. ${Number(guia.monto_cod_neto).toFixed(2)})`
          : '';

      bloqueEstado.className = 'estado-confirmado';
      bloqueEstado.textContent = `✓ Guía ${guia.id} (${datosGuia.nombre_destinatario}) · Estado: ${guia.estado}`;

      if (guia.estado === 'prueba') {
        agregarBurbujaConAdjunto({
          texto: `Modo prueba completado en ${nombreEmp} (${datosGuia.nombre_destinatario}): se llenó el formulario SIN emitir la guía real.${detalleForza}\nRevisa la captura:`,
          tipo: 'exito',
          captura: guia.captura,
        });
      } else if (guia.estado === 'creada') {
        agregarBurbujaConAdjunto({
          texto: `¡Guía creada en ${nombreEmp} (${datosGuia.nombre_destinatario})! Número/ID: ${guia.numero_transaccion}${detalleForza}`,
          tipo: 'exito',
          archivoGuia: guia.archivo_guia,
          numeroTransaccion: guia.numero_transaccion,
        });
      } else {
        agregarBurbuja(
          `Guía ${guia.id} (${datosGuia.nombre_destinatario}) guardada con estado "${guia.estado}".`,
          'exito'
        );
      }

      cargarHistorial();
      return;
    }
  }

  function renderVistaResumen() {
    const esCargo = datosActuales.empresa === 'cargo_expreso';
    const badgeClase = esCargo ? 'badge-cargo' : 'badge-forza';
    const resumenRemitente =
      datosActuales.tipo_remitente === 'favorito'
        ? `Favorito: ${datosActuales.remitente_favorito}`
        : datosActuales.tipo_remitente === 'otra_persona'
          ? `${datosActuales.remitente_nombre} (${datosActuales.remitente_telefono}, ${datosActuales.remitente_direccion}, ${datosActuales.remitente_ciudad})`
          : 'No especificado';

    tarjeta.innerHTML = `
      <div class="tarjeta-resumen-cabecera">
        <h3>Resumen de la guía</h3>
        <span class="badge ${badgeClase}">${escaparHTML(nombreEmpresaBonito(datosActuales.empresa))}</span>
      </div>
      <div class="resumen-grid">
        <div class="resumen-fila">
          <span class="resumen-etiqueta">Remitente</span>
          <span class="resumen-valor">${escaparHTML(resumenRemitente)}</span>
        </div>
        <div class="resumen-fila">
          <span class="resumen-etiqueta">Destinatario</span>
          <span class="resumen-valor">${escaparHTML(datosActuales.nombre_destinatario)}</span>
        </div>
        <div class="resumen-fila">
          <span class="resumen-etiqueta">Teléfono</span>
          <span class="resumen-valor">${escaparHTML(datosActuales.telefono)}</span>
        </div>
        <div class="resumen-fila">
          <span class="resumen-etiqueta">Dirección</span>
          <span class="resumen-valor">${escaparHTML(datosActuales.direccion)}</span>
        </div>
        <div class="resumen-fila">
          <span class="resumen-etiqueta">Ciudad</span>
          <span class="resumen-valor">${escaparHTML(datosActuales.ciudad)}</span>
        </div>
        <div class="resumen-fila">
          <span class="resumen-etiqueta">Peso</span>
          <span class="resumen-valor">${escaparHTML(datosActuales.peso_kg)}</span>
        </div>
        <div class="resumen-fila">
          <span class="resumen-etiqueta">Monto a cobrar</span>
          <span class="resumen-valor">L. ${Number(datosActuales.monto_cobrar).toFixed(2)}</span>
        </div>
        <div class="resumen-fila">
          <span class="resumen-etiqueta">Observaciones</span>
          <span class="resumen-valor">${escaparHTML(datosActuales.observaciones || 'Ninguna')}</span>
        </div>
      </div>
      <p class="texto-error oculto" data-error></p>
      <div class="tarjeta-acciones">
        <button type="button" class="btn btn-secundario" data-accion="editar">Editar</button>
        <button type="button" class="btn btn-exito" data-accion="confirmar">Confirmar</button>
      </div>
    `;

    const btnEditar = tarjeta.querySelector('[data-accion="editar"]');
    const btnConfirmar = tarjeta.querySelector('[data-accion="confirmar"]');
    const msgError = tarjeta.querySelector('[data-error]');

    btnEditar.addEventListener('click', () => renderVistaEdicion());

    btnConfirmar.addEventListener('click', async () => {
      btnConfirmar.disabled = true;
      btnEditar.disabled = true;
      btnConfirmar.textContent = 'Encolando...';
      msgError.classList.add('oculto');

      try {
        const res = await fetch('/api/guias/encolar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(datosActuales),
        });

        if (res.status === 401) {
          mostrarPantalla('login');
          return;
        }

        const data = await res.json();
        if (!res.ok) {
          throw new Error(
            Array.isArray(data.errores) ? data.errores.join(' ') : data.error || 'Error al confirmar.'
          );
        }

        if (data.remitenteFijo) {
          estadoApp.remitenteFijo = data.remitenteFijo;
          actualizarBarraRapida();
        }

        const acciones = tarjeta.querySelector('.tarjeta-acciones');
        const bloqueEstado = document.createElement('div');
        bloqueEstado.className = 'estado-procesando';
        bloqueEstado.textContent =
          '⏳ Procesando en segundo plano... Ya puedes pegar la siguiente guía';
        acciones.replaceWith(bloqueEstado);

        inputMensaje.focus();
        monitorearTrabajoEnSegundoPlano(data.trabajoId, bloqueEstado, { ...datosActuales });
      } catch (err) {
        msgError.textContent = err.message;
        msgError.classList.remove('oculto');
        btnConfirmar.disabled = false;
        btnEditar.disabled = false;
        btnConfirmar.textContent = 'Confirmar';
      }
    });

    bajarAlFinalChat();

    if (autoConfirmar) {
      btnConfirmar.click();
    }
  }

  function renderVistaEdicion() {
    const esFavorito = datosActuales.tipo_remitente !== 'otra_persona';
    tarjeta.innerHTML = `
      <div class="tarjeta-resumen-cabecera">
        <h3>Editar datos de la guía</h3>
      </div>
      <form class="form-editar">
        <div class="campo-editar">
          <label>Empresa</label>
          <select name="empresa" required>
            <option value="cargo_expreso" ${datosActuales.empresa === 'cargo_expreso' ? 'selected' : ''}>Cargo Expreso</option>
            <option value="forza" ${datosActuales.empresa === 'forza' ? 'selected' : ''}>Forza</option>
          </select>
        </div>
        <div class="campo-editar">
          <label>Tipo de remitente</label>
          <select name="tipo_remitente" required>
            <option value="favorito" ${esFavorito ? 'selected' : ''}>Remitente favorito</option>
            <option value="otra_persona" ${!esFavorito ? 'selected' : ''}>Otra persona</option>
          </select>
        </div>
        <div class="campo-editar ${esFavorito ? '' : 'oculto'}" data-bloque-remitente-fav>
          <label>Nombre exacto del remitente favorito</label>
          <input name="remitente_favorito" type="text" value="${escaparHTML(datosActuales.remitente_favorito || '')}" />
        </div>
        <div class="${!esFavorito ? '' : 'oculto'}" data-bloque-remitente-otro>
          <div class="campo-editar">
            <label>Nombre del remitente</label>
            <input name="remitente_nombre" type="text" value="${escaparHTML(datosActuales.remitente_nombre || '')}" />
          </div>
          <div class="campo-editar">
            <label>Teléfono del remitente</label>
            <input name="remitente_telefono" type="tel" value="${escaparHTML(datosActuales.remitente_telefono || '')}" />
          </div>
          <div class="campo-editar">
            <label>Dirección del remitente</label>
            <input name="remitente_direccion" type="text" value="${escaparHTML(datosActuales.remitente_direccion || '')}" />
          </div>
          <div class="campo-editar">
            <label>Ciudad del remitente</label>
            <input name="remitente_ciudad" type="text" value="${escaparHTML(datosActuales.remitente_ciudad || '')}" />
          </div>
        </div>
        <div class="campo-editar">
          <label>Nombre del destinatario</label>
          <input name="nombre_destinatario" type="text" value="${escaparHTML(datosActuales.nombre_destinatario)}" required />
        </div>
        <div class="campo-editar">
          <label>Teléfono (Honduras)</label>
          <input name="telefono" type="tel" value="${escaparHTML(datosActuales.telefono)}" required />
        </div>
        <div class="campo-editar">
          <label>Dirección</label>
          <input name="direccion" type="text" value="${escaparHTML(datosActuales.direccion)}" required />
        </div>
        <div class="campo-editar">
          <label>Ciudad</label>
          <input name="ciudad" type="text" value="${escaparHTML(datosActuales.ciudad)}" required />
        </div>
        <div class="dos-columnas">
          <div class="campo-editar">
            <label>Peso</label>
            <input name="peso_kg" type="number" step="0.01" min="0.01" value="${escaparHTML(datosActuales.peso_kg)}" required />
          </div>
          <div class="campo-editar">
            <label>Monto a cobrar (L.)</label>
            <input name="monto_cobrar" type="number" step="0.01" min="0" value="${escaparHTML(datosActuales.monto_cobrar)}" required />
          </div>
        </div>
        <div class="campo-editar">
          <label>Observaciones</label>
          <input name="observaciones" type="text" value="${escaparHTML(datosActuales.observaciones)}" placeholder="Opcional" />
        </div>
        <p class="texto-error oculto" data-error-editar></p>
        <div class="tarjeta-acciones">
          <button type="button" class="btn btn-secundario" data-accion="cancelar">Cancelar</button>
          <button type="submit" class="btn btn-primario">Aplicar cambios</button>
        </div>
      </form>
    `;

    const formEditar = tarjeta.querySelector('.form-editar');
    const selectTipoRem = formEditar.querySelector('[name="tipo_remitente"]');
    const bloqueRemFav = formEditar.querySelector('[data-bloque-remitente-fav]');
    const bloqueRemOtro = formEditar.querySelector('[data-bloque-remitente-otro]');
    const btnCancelar = tarjeta.querySelector('[data-accion="cancelar"]');
    const msgError = tarjeta.querySelector('[data-error-editar]');

    selectTipoRem.addEventListener('change', () => {
      const fav = selectTipoRem.value === 'favorito';
      bloqueRemFav.classList.toggle('oculto', !fav);
      bloqueRemOtro.classList.toggle('oculto', fav);
    });

    btnCancelar.addEventListener('click', () => renderVistaResumen());

    formEditar.addEventListener('submit', async (e) => {
      e.preventDefault();
      msgError.classList.add('oculto');

      const formData = new FormData(formEditar);
      const editados = {
        empresa: formData.get('empresa'),
        tipo_remitente: formData.get('tipo_remitente'),
        remitente_favorito: formData.get('remitente_favorito'),
        remitente_nombre: formData.get('remitente_nombre'),
        remitente_telefono: formData.get('remitente_telefono'),
        remitente_direccion: formData.get('remitente_direccion'),
        remitente_ciudad: formData.get('remitente_ciudad'),
        nombre_destinatario: formData.get('nombre_destinatario'),
        telefono: formData.get('telefono'),
        direccion: formData.get('direccion'),
        ciudad: formData.get('ciudad'),
        peso_kg: formData.get('peso_kg'),
        monto_cobrar: formData.get('monto_cobrar'),
        observaciones: formData.get('observaciones'),
      };

      try {
        const res = await fetch('/api/guias/validar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(editados),
        });

        if (res.status === 401) {
          mostrarPantalla('login');
          return;
        }

        const data = await res.json();
        if (!res.ok) {
          throw new Error(
            Array.isArray(data.errores) ? data.errores.join(' ') : 'Hay datos inválidos.'
          );
        }

        datosActuales = data.datos;
        renderVistaResumen();
      } catch (err) {
        msgError.textContent = err.message;
        msgError.classList.remove('oculto');
      }
    });

    bajarAlFinalChat();
  }

  renderVistaResumen();
  listaMensajes.appendChild(tarjeta);
  bajarAlFinalChat();
}

async function cargarHistorial() {
  try {
    const res = await fetch('/api/guias');
    if (res.status === 401) {
      mostrarPantalla('login');
      return;
    }

    const data = await res.json();
    const guias = Array.isArray(data.guias) ? data.guias : [];
    contadorGuias.textContent = String(guias.length);

    if (guias.length === 0) {
      listaHistorial.innerHTML = `
        <div class="historial-vacio">
          Todavía no tienes guías guardadas.<br />
          Crea tu primera guía desde el Chat y presiona Confirmar.
        </div>
      `;
      return;
    }

    listaHistorial.innerHTML = guias
      .map((guia) => {
        const d = guia.datos || {};
        const esCargo = d.empresa === 'cargo_expreso';
        const fechaFormateada = new Date(guia.fecha).toLocaleString('es-HN', {
          dateStyle: 'short',
          timeStyle: 'short',
        });

        const bloqueDescarga = guia.archivo_guia
          ? `<div class="adjunto-box">
               <a href="${escaparHTML(guia.archivo_guia)}" target="_blank" rel="noopener noreferrer" download class="btn btn-primario btn-enlace">
                 Descargar guía ${escaparHTML(guia.numero_transaccion || '')}
               </a>
             </div>`
          : '';

        const bloqueCaptura = guia.captura
          ? `<div class="adjunto-box">
               <a href="${escaparHTML(guia.captura)}" target="_blank" rel="noopener noreferrer" class="btn btn-secundario btn-enlace">
                 Ver captura de prueba
               </a>
             </div>`
          : '';

        return `
          <article class="guia-item">
            <div class="guia-item-top">
              <div>
                <span class="badge ${esCargo ? 'badge-cargo' : 'badge-forza'}">
                  ${escaparHTML(nombreEmpresaBonito(d.empresa))}
                </span>
                <span class="badge ${claseBadgeEstado(guia.estado)}">${escaparHTML(guia.estado)}</span>
              </div>
              <span class="guia-fecha">${escaparHTML(fechaFormateada)}</span>
            </div>
            <div class="resumen-grid">
              <div class="resumen-fila">
                <span class="resumen-etiqueta">ID / Transacción</span>
                <span class="resumen-valor">${escaparHTML(guia.numero_transaccion || guia.id)}</span>
              </div>
              <div class="resumen-fila">
                <span class="resumen-etiqueta">Destinatario</span>
                <span class="resumen-valor">${escaparHTML(d.nombre_destinatario)}</span>
              </div>
              <div class="resumen-fila">
                <span class="resumen-etiqueta">Teléfono</span>
                <span class="resumen-valor">${escaparHTML(d.telefono)}</span>
              </div>
              <div class="resumen-fila">
                <span class="resumen-etiqueta">Dirección</span>
                <span class="resumen-valor">${escaparHTML(d.direccion)}, ${escaparHTML(d.ciudad)}</span>
              </div>
              <div class="resumen-fila">
                <span class="resumen-etiqueta">Peso / Cobro</span>
                <span class="resumen-valor">${escaparHTML(d.peso_kg)} · L. ${Number(d.monto_cobrar).toFixed(2)}</span>
              </div>
              ${
                d.observaciones
                  ? `<div class="resumen-fila">
                      <span class="resumen-etiqueta">Notas</span>
                      <span class="resumen-valor">${escaparHTML(d.observaciones)}</span>
                    </div>`
                  : ''
              }
            </div>
            ${bloqueDescarga}
            ${bloqueCaptura}
          </article>
        `;
      })
      .join('');
  } catch (err) {
    console.error('Error al cargar historial:', err);
  }
}

// ---------------------------------------------------------------------------
// Panel de Administración de Usuarios (solo admin)
// ---------------------------------------------------------------------------

async function cargarUsuariosAdmin() {
  if (!esAdmin()) return;
  try {
    const res = await fetch('/api/admin/usuarios');
    if (res.status === 401) {
      mostrarPantalla('login');
      return;
    }
    const data = await res.json();
    const usuarios = Array.isArray(data.usuarios) ? data.usuarios : [];

    listaUsuarios.innerHTML = usuarios
      .map((u) => {
        const esPropio = u.username === estadoApp.usuario?.username;
        return `
          <article class="guia-item" data-user="${escaparHTML(u.username)}">
            <div class="guia-item-top">
              <div>
                <strong>${escaparHTML(u.nombre)}</strong>
                <span style="color:#64748b;font-size:0.85rem;">(@${escaparHTML(u.username)})</span>
              </div>
              <div>
                <span class="badge ${u.rol === 'admin' ? 'badge-creada' : 'badge-forza'}">${escaparHTML(u.rol)}</span>
                <span class="badge ${u.activo ? 'badge-simulada' : 'badge-inactivo'}">${u.activo ? 'activo' : 'desactivado'}</span>
              </div>
            </div>
            <div class="usuario-acciones">
              <button type="button" class="btn-mini btn-mini-sec" data-accion="clave" data-user="${escaparHTML(u.username)}">
                Cambiar clave
              </button>
              ${
                !esPropio
                  ? `<button type="button" class="btn-mini btn-mini-sec" data-accion="toggle" data-activo="${u.activo}" data-user="${escaparHTML(u.username)}">
                       ${u.activo ? 'Desactivar' : 'Activar'}
                     </button>
                     <button type="button" class="btn-mini btn-mini-peligro" data-accion="eliminar" data-user="${escaparHTML(u.username)}">
                       Eliminar
                     </button>`
                  : '<span style="font-size:0.78rem;color:#64748b;align-self:center;">Tu cuenta actual</span>'
              }
            </div>
          </article>
        `;
      })
      .join('');
  } catch (err) {
    console.error('Error al cargar usuarios:', err);
  }
}

formCrearUsuario.addEventListener('submit', async (e) => {
  e.preventDefault();
  adminError.classList.add('oculto');
  adminExito.classList.add('oculto');

  try {
    const res = await fetch('/api/admin/usuarios', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: adminNuevoUser.value.trim(),
        nombre: adminNuevoNombre.value.trim(),
        password: adminNuevoPass.value,
        rol: adminNuevoRol.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'No se pudo crear el usuario.');
    }

    adminExito.textContent = `Usuario "@${data.usuario.username}" creado. Ya puede iniciar sesión con su clave.`;
    adminExito.classList.remove('oculto');
    formCrearUsuario.reset();
    cargarUsuariosAdmin();
  } catch (err) {
    adminError.textContent = err.message;
    adminError.classList.remove('oculto');
  }
});

listaUsuarios.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-accion]');
  if (!btn) return;

  const accion = btn.dataset.accion;
  const username = btn.dataset.user;
  adminError.classList.add('oculto');
  adminExito.classList.add('oculto');

  try {
    if (accion === 'toggle') {
      const activoActual = btn.dataset.activo === 'true';
      const res = await fetch(`/api/admin/usuarios/${encodeURIComponent(username)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activo: !activoActual }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      cargarUsuariosAdmin();
    } else if (accion === 'clave') {
      const nuevaClave = window.prompt(`Nueva contraseña para @${username} (mínimo 6 caracteres):`);
      if (!nuevaClave) return;
      const res = await fetch(`/api/admin/usuarios/${encodeURIComponent(username)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: nuevaClave }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      adminExito.textContent = `Contraseña actualizada para @${username}.`;
      adminExito.classList.remove('oculto');
    } else if (accion === 'eliminar') {
      if (!window.confirm(`¿Eliminar permanentemente al usuario @${username}?`)) return;
      const res = await fetch(`/api/admin/usuarios/${encodeURIComponent(username)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      cargarUsuariosAdmin();
    }
  } catch (err) {
    adminError.textContent = err.message;
    adminError.classList.remove('oculto');
  }
});

// ---------------------------------------------------------------------------
// Eventos principales
// ---------------------------------------------------------------------------

async function verificarSesionInicial() {
  try {
    const res = await fetch('/api/auth/estado');
    const data = await res.json();
    if (data.defaults) estadoApp.defaults = data.defaults;
    estadoApp.usuario = data.usuario || null;
    estadoApp.portalActivo = data.portalActivo || null;
    estadoApp.remitenteFijo = data.remitenteFijo || null;

    if (!data.autenticado || !estadoApp.usuario) {
      mostrarPantalla('login');
    } else if (!estadoApp.portalActivo) {
      mostrarPantalla('portal');
    } else {
      mostrarPantalla('app');
    }
  } catch (err) {
    mostrarPantalla('login');
  }
}

formLogin.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError.classList.add('oculto');
  btnLogin.disabled = true;
  btnLogin.textContent = 'Verificando...';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: inputUsername.value.trim(),
        password: inputPassword.value,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'No se pudo iniciar sesión.');
    }

    if (data.defaults) estadoApp.defaults = data.defaults;
    estadoApp.usuario = data.usuario;
    estadoApp.portalActivo = null;
    mostrarPantalla('portal');
  } catch (err) {
    loginError.textContent = err.message;
    loginError.classList.remove('oculto');
  } finally {
    btnLogin.disabled = false;
    btnLogin.textContent = 'Entrar';
  }
});

botonesEmpresa.forEach((btn) => {
  btn.addEventListener('click', () => seleccionarEmpresaEnFormulario(btn.dataset.empresa));
});

formPortal.addEventListener('submit', async (e) => {
  e.preventDefault();
  portalError.classList.add('oculto');

  if (!estadoApp.empresaSeleccionadaForm) {
    portalError.textContent = 'Selecciona primero una empresa.';
    portalError.classList.remove('oculto');
    return;
  }

  btnPortalContinuar.disabled = true;
  btnPortalContinuar.textContent = 'Guardando...';

  try {
    const res = await fetch('/api/portal/seleccionar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        empresa: estadoApp.empresaSeleccionadaForm,
        usuario: inputPortalUsuario.value.trim(),
        clave: inputPortalClave.value,
        modoPrueba: inputPortalModoPrueba.checked,
      }),
    });

    if (res.status === 401) {
      mostrarPantalla('login');
      return;
    }

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'No se pudo configurar la empresa.');
    }

    estadoApp.portalActivo = data.portalActivo;
    inputPortalClave.value = '';
    listaMensajes.innerHTML = '';
    mostrarPantalla('app');
    cambiarTab('chat');
  } catch (err) {
    portalError.textContent = err.message;
    portalError.classList.remove('oculto');
  } finally {
    btnPortalContinuar.disabled = false;
    btnPortalContinuar.textContent = 'Continuar al chat';
  }
});

btnPortalIrAdmin.addEventListener('click', () => {
  mostrarPantalla('app');
  cambiarTab('admin');
});

async function cerrarSesion() {
  await fetch('/api/auth/logout', { method: 'POST' });
  estadoApp.usuario = null;
  estadoApp.portalActivo = null;
  estadoApp.remitenteFijo = null;
  actualizarBarraRapida();
  mostrarPantalla('login');
}

btnCambiarRemitente.addEventListener('click', async () => {
  await fetch('/api/chat/remitente-fijo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ limpiar: true }),
  });
  estadoApp.remitenteFijo = null;
  actualizarBarraRapida();
  agregarBurbuja(
    'Remitente limpiado. En la próxima guía dime quién es el remitente (favorito u otra persona).',
    'ia'
  );
});

btnSalir.addEventListener('click', cerrarSesion);
btnPortalSalir.addEventListener('click', cerrarSesion);
btnCambiarEmpresa.addEventListener('click', () => mostrarPantalla('portal'));

btnNuevoEnvio.addEventListener('click', async () => {
  const res = await fetch('/api/chat/reiniciar', { method: 'POST' });
  if (res.status === 401) {
    mostrarPantalla('login');
    return;
  }
  listaMensajes.innerHTML = '';
  agregarMensajeBienvenida();
  cambiarTab('chat');
});

tabChat.addEventListener('click', () => cambiarTab('chat'));
tabHistorial.addEventListener('click', () => cambiarTab('historial'));
tabAdmin.addEventListener('click', () => cambiarTab('admin'));
btnRecargarHistorial.addEventListener('click', () => cargarHistorial());
btnRecargarUsuarios.addEventListener('click', () => cargarUsuariosAdmin());

inputMensaje.addEventListener('input', () => {
  inputMensaje.style.height = 'auto';
  inputMensaje.style.height = `${Math.min(inputMensaje.scrollHeight, 120)}px`;
});

inputMensaje.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    formChat.requestSubmit();
  }
});

formChat.addEventListener('submit', async (e) => {
  e.preventDefault();
  const texto = inputMensaje.value.trim();
  if (!texto) return;

  agregarBurbuja(texto, 'usuario');
  inputMensaje.value = '';
  inputMensaje.style.height = 'auto';

  inputMensaje.disabled = true;
  btnEnviar.disabled = true;
  const burbujaCargando = agregarBurbuja('Analizando datos con IA...', 'ia');

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mensaje: texto }),
    });

    if (res.status === 401) {
      burbujaCargando.remove();
      mostrarPantalla('login');
      return;
    }

    const data = await res.json();
    burbujaCargando.remove();

    if (!res.ok) {
      agregarBurbuja(data.error || 'Error al procesar el mensaje.', 'error');
      return;
    }

    if (data.tipo === 'pregunta') {
      agregarBurbuja(data.mensaje, 'ia');
    } else if (data.tipo === 'error_validacion') {
      agregarBurbuja(data.mensaje, 'error');
    } else if (data.tipo === 'resumen') {
      const auto = Boolean(checkAutoConfirmar && checkAutoConfirmar.checked);
      if (!auto) {
        agregarBurbuja(data.mensaje, 'ia');
      }
      agregarTarjetaResumen(data.datos, { autoConfirmar: auto });
    }
  } catch (err) {
    burbujaCargando.remove();
    agregarBurbuja('No se pudo conectar con el servidor. Revisa tu conexión.', 'error');
  } finally {
    inputMensaje.disabled = false;
    btnEnviar.disabled = false;
    inputMensaje.focus();
  }
});

verificarSesionInicial();
