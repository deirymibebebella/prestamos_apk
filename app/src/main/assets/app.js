/* Mis Préstamos — lógica de la aplicación (base de datos local + respaldo en Google Sheets) */
(function () {
  'use strict';

  // ---------------------------------------------------------------- utilidades
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function hoy() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function ahora() { return new Date().toISOString(); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function num(v) { var n = parseFloat(String(v == null ? '' : v).replace(/,/g, '')); return isNaN(n) ? 0 : n; }
  var r2 = Calc.r2;
  function FQ(f) { return Calc.FREQ[f] || Calc.FREQ.mensual; }
  var MONEDA = 'RD$';
  function fm(n) {
    n = r2(n);
    var neg = n < 0; n = Math.abs(n);
    var p = n.toFixed(2).split('.');
    p[0] = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + MONEDA + p.join('.');
  }
  var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  function fd(d) {
    if (!d) return '—';
    var p = String(d).slice(0, 10).split('-');
    return (+p[2]) + ' ' + MESES[+p[1] - 1] + ' ' + p[0];
  }
  function iniciales(n) {
    var p = String(n || '?').trim().split(/\s+/);
    return ((p[0] || '?')[0] + (p[1] ? p[1][0] : '')).toUpperCase();
  }
  function toast(msg, ms) {
    var t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, ms || 2600);
  }

  // ---------------------------------------------------------------- base de datos
  var A = window.Android;
  var DB = {
    q: function (sql, params) {
      var r = JSON.parse(A.query(sql, JSON.stringify(params || [])));
      if (r && r.error) throw new Error(r.error);
      return r;
    },
    x: function (sql, params) {
      var r = JSON.parse(A.exec(sql, JSON.stringify(params || [])));
      if (r && r.error) throw new Error(r.error);
    },
    batch: function (list) {
      var r = JSON.parse(A.batch(JSON.stringify(list)));
      if (r && r.error) throw new Error(r.error);
    }
  };

  var COLS = {
    clientes: ['id', 'nombre', 'cedula', 'telefono', 'direccion', 'notas', 'creado', 'actualizado'],
    prestamos: ['id', 'cliente_id', 'monto', 'tasa', 'frecuencia', 'modalidad', 'cuotas', 'fecha_inicio', 'estado', 'notas', 'creado', 'actualizado'],
    pagos: ['id', 'prestamo_id', 'cliente_id', 'fecha', 'monto', 'interes', 'capital', 'mora', 'nota', 'anulado', 'creado', 'actualizado']
  };
  var NUMERICOS = { monto: 1, tasa: 1, cuotas: 1, interes: 1, capital: 1, mora: 1, anulado: 1 };
  var HOJA = { clientes: 'Clientes', prestamos: 'Prestamos', pagos: 'Pagos' };

  function crearEsquema() {
    DB.x('CREATE TABLE IF NOT EXISTS config (clave TEXT PRIMARY KEY, valor TEXT)');
    DB.x('CREATE TABLE IF NOT EXISTS clientes (id TEXT PRIMARY KEY, nombre TEXT, cedula TEXT, telefono TEXT, direccion TEXT, notas TEXT, creado TEXT, actualizado TEXT)');
    DB.x('CREATE TABLE IF NOT EXISTS prestamos (id TEXT PRIMARY KEY, cliente_id TEXT, monto REAL, tasa REAL, frecuencia TEXT, modalidad TEXT, cuotas INTEGER, fecha_inicio TEXT, estado TEXT, notas TEXT, creado TEXT, actualizado TEXT)');
    DB.x('CREATE TABLE IF NOT EXISTS pagos (id TEXT PRIMARY KEY, prestamo_id TEXT, cliente_id TEXT, fecha TEXT, monto REAL, interes REAL, capital REAL, mora REAL, nota TEXT, anulado INTEGER DEFAULT 0, creado TEXT, actualizado TEXT)');
    DB.x('CREATE TABLE IF NOT EXISTS sync_queue (seq INTEGER PRIMARY KEY AUTOINCREMENT, tabla TEXT, registro_id TEXT, datos TEXT, creado TEXT)');
    DB.x('CREATE INDEX IF NOT EXISTS ix_prest_cli ON prestamos(cliente_id)');
    DB.x('CREATE INDEX IF NOT EXISTS ix_pago_prest ON pagos(prestamo_id)');
  }
  function cfg(k, def) {
    var r = DB.q('SELECT valor FROM config WHERE clave=?', [k]);
    return r.length ? r[0].valor : def;
  }
  function setCfg(k, v) { DB.x('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)', [k, v == null ? '' : String(v)]); }

  /** Guarda (inserta o reemplaza) un registro y lo pone en la cola de respaldo. */
  function guardar(tabla, obj) {
    var cols = COLS[tabla];
    obj.actualizado = ahora();
    if (!obj.creado) obj.creado = obj.actualizado;
    var vals = cols.map(function (c) { return obj[c] == null ? (NUMERICOS[c] ? 0 : '') : obj[c]; });
    DB.batch([
      { sql: 'INSERT OR REPLACE INTO ' + tabla + ' (' + cols.join(',') + ') VALUES (' + cols.map(function () { return '?'; }).join(',') + ')', params: vals },
      { sql: 'INSERT INTO sync_queue (tabla, registro_id, datos, creado) VALUES (?,?,?,?)', params: [tabla, obj.id, JSON.stringify(pick(obj, cols)), ahora()] }
    ]);
    cache = null;
    Sync.programar();
    return obj;
  }
  function pick(o, cols) { var r = {}; cols.forEach(function (c) { r[c] = o[c] == null ? '' : o[c]; }); return r; }

  // Carga todo y calcula estados (cacheado hasta la próxima escritura o cambio de día).
  var cache = null;
  function datos() {
    var h = hoy();
    if (cache && cache.hoy === h) return cache;
    var clientes = DB.q('SELECT * FROM clientes ORDER BY nombre COLLATE NOCASE');
    var prestamos = DB.q("SELECT * FROM prestamos WHERE estado <> 'anulado' ORDER BY fecha_inicio DESC");
    var pagos = DB.q('SELECT * FROM pagos ORDER BY fecha DESC, creado DESC');
    var cliById = {}, pagosPorPrest = {}, prestPorCli = {};
    clientes.forEach(function (c) { cliById[c.id] = c; prestPorCli[c.id] = []; });
    pagos.forEach(function (p) { (pagosPorPrest[p.prestamo_id] = pagosPorPrest[p.prestamo_id] || []).push(p); });
    prestamos.forEach(function (p) {
      var validos = (pagosPorPrest[p.id] || []).filter(function (x) { return !Number(x.anulado); });
      p.st = Calc.estado(p, validos, h);
      p.cliente = cliById[p.cliente_id] || { nombre: '(cliente eliminado)', id: p.cliente_id };
      (prestPorCli[p.cliente_id] = prestPorCli[p.cliente_id] || []).push(p);
      var est = p.st.saldado ? 'saldado' : 'activo';
      if (p.estado !== est) { p.estado = est; guardarSilencioso(p); }
    });
    cache = { hoy: h, clientes: clientes, prestamos: prestamos, pagos: pagos, cliById: cliById, pagosPorPrest: pagosPorPrest, prestPorCli: prestPorCli };
    return cache;
  }
  function guardarSilencioso(p) {
    var copia = pick(p, COLS.prestamos);
    copia.actualizado = ahora();
    DB.batch([
      { sql: 'UPDATE prestamos SET estado=?, actualizado=? WHERE id=?', params: [copia.estado, copia.actualizado, copia.id] },
      { sql: 'INSERT INTO sync_queue (tabla, registro_id, datos, creado) VALUES (?,?,?,?)', params: ['prestamos', copia.id, JSON.stringify(copia), ahora()] }
    ]);
    Sync.programar();
  }

  // ---------------------------------------------------------------- HTTP / Google Sheets
  var httpCbs = {};
  window.__httpCb = function (id, status, text) {
    var cb = httpCbs[id]; delete httpCbs[id];
    if (cb) cb(status, text);
  };
  function http(method, url, body) {
    return new Promise(function (resolve, reject) {
      var id = uid();
      httpCbs[id] = function (status, text) {
        if (status === 0) return reject(new Error('Sin conexión: ' + text));
        var j;
        try { j = JSON.parse(text); } catch (e) {
          return reject(new Error('La dirección no respondió como se esperaba. Verifique que la implementación del script tenga acceso "Cualquier persona" y que la URL termine en /exec.'));
        }
        if (!j.ok) return reject(new Error(j.error || 'Error en la hoja'));
        resolve(j);
      };
      A.http(id, method, url, body == null ? null : JSON.stringify(body));
    });
  }
  function urlScript() { return cfg('script_url', ''); }
  function token() { return cfg('token', ''); }
  function conToken(url, extra) {
    return url + (url.indexOf('?') >= 0 ? '&' : '?') + extra + '&token=' + encodeURIComponent(token());
  }

  function resumenFilas() {
    var d = datos();
    return d.prestamos.map(function (p) {
      var s = p.st, F = FQ(p.frecuencia);
      return {
        'Cliente': p.cliente.nombre, 'Teléfono': p.cliente.telefono || '', 'Préstamo ID': p.id,
        'Fecha inicio': p.fecha_inicio, 'Modalidad': p.modalidad === 'cuota' ? 'Cuota fija' : 'Rédito',
        'Frecuencia': F.nombre || p.frecuencia, 'Tasa mensual %': p.tasa, 'Monto prestado': p.monto,
        'Capital pendiente': s.capitalPendiente, 'Atrasado': s.atraso, 'Saldo total': s.saldo,
        'Total pagado': s.pagadoTotal, 'Próximo pago': s.proximoPago || '', 'Días de atraso': s.diasAtraso,
        'Estado': s.saldado ? 'Saldado' : (s.atraso > 0.009 ? (s.diasAtraso > 0 ? 'Atrasado' : 'Vence hoy') : 'Al día'), 'Actualizado': ahora().slice(0, 16).replace('T', ' ')
      };
    });
  }

  var Sync = {
    timer: null, corriendo: false, ultimoError: '',
    programar: function () {
      clearTimeout(Sync.timer);
      Sync.timer = setTimeout(Sync.enviar, 1500);
      Sync.pintar();
    },
    pendientes: function () { return DB.q('SELECT COUNT(*) AS n FROM sync_queue')[0].n; },
    pintar: function () {
      var el = $('sync'); if (!el) return;
      if (!urlScript()) { el.textContent = 'Sin respaldo'; el.className = 'err'; return; }
      var n = Sync.pendientes();
      if (Sync.corriendo) { el.textContent = 'Respaldando…'; el.className = ''; }
      else if (n > 0) { el.textContent = n + ' por respaldar'; el.className = Sync.ultimoError ? 'err' : ''; }
      else { el.textContent = '✓ Respaldado'; el.className = ''; }
    },
    enviar: function () {
      if (Sync.corriendo || !urlScript()) return Promise.resolve();
      if (A.isOnline && !A.isOnline()) { Sync.ultimoError = 'Sin internet'; Sync.pintar(); return Promise.resolve(); }
      var filas = DB.q('SELECT * FROM sync_queue ORDER BY seq LIMIT 300');
      if (!filas.length) { Sync.pintar(); return Promise.resolve(); }
      Sync.corriendo = true; Sync.pintar();
      var ops = filas.map(function (f) { return { sheet: HOJA[f.tabla], row: JSON.parse(f.datos) }; });
      var maxSeq = filas[filas.length - 1].seq;
      return http('POST', urlScript(), { action: 'sync', token: token(), ops: ops, resumen: resumenFilas() })
        .then(function () {
          DB.x('DELETE FROM sync_queue WHERE seq <= ?', [maxSeq]);
          Sync.corriendo = false; Sync.ultimoError = '';
          setCfg('ultimo_respaldo', ahora());
          if (Sync.pendientes() > 0) return Sync.enviar();
          Sync.pintar();
        })
        .catch(function (e) {
          Sync.corriendo = false; Sync.ultimoError = e.message; Sync.pintar();
          clearTimeout(Sync.timer);
          Sync.timer = setTimeout(Sync.enviar, 60000); // reintento en 1 minuto
        });
    },
    respaldoCompleto: function () {
      var data = {};
      Object.keys(COLS).forEach(function (t) { data[HOJA[t]] = DB.q('SELECT ' + COLS[t].join(',') + ' FROM ' + t); });
      return http('POST', urlScript(), { action: 'replaceAll', token: token(), data: data, resumen: resumenFilas() })
        .then(function () { DB.x('DELETE FROM sync_queue'); setCfg('ultimo_respaldo', ahora()); Sync.ultimoError = ''; Sync.pintar(); });
    },
    descargar: function (url) {
      return http('GET', conToken(url, 'action=export'), null).then(function (j) { return j.data || {}; });
    },
    importar: function (data) {
      var list = [];
      Object.keys(COLS).forEach(function (t) {
        list.push({ sql: 'DELETE FROM ' + t, params: [] });
        (data[HOJA[t]] || []).forEach(function (row) {
          if (!row.id) return;
          var vals = COLS[t].map(function (c) {
            var v = row[c];
            if (NUMERICOS[c]) return num(v);
            return v == null ? '' : String(v);
          });
          list.push({ sql: 'INSERT OR REPLACE INTO ' + t + ' (' + COLS[t].join(',') + ') VALUES (' + COLS[t].map(function () { return '?'; }).join(',') + ')', params: vals });
        });
      });
      list.push({ sql: 'DELETE FROM sync_queue', params: [] });
      DB.batch(list);
      cache = null;
    }
  };
  function contar(data) {
    return { c: (data.Clientes || []).length, p: (data.Prestamos || []).length, g: (data.Pagos || []).length };
  }

  // ---------------------------------------------------------------- navegación
  var pila = [];      // [{v:'cliente', a:{...}}]
  var tabActual = 'inicio';
  var VISTAS = {};

  function ir(v, a) { pila.push({ v: v, a: a || {} }); pintar(); window.scrollTo(0, 0); }
  function reemplazar(v, a) { pila.pop(); ir(v, a); }
  function pintar() {
    var top = pila[pila.length - 1];
    $('btnBack').style.display = pila.length > 1 ? '' : 'none';
    $('tabs').style.display = top.v === 'setup' ? 'none' : '';
    var botones = document.querySelectorAll('nav.tabs button');
    for (var i = 0; i < botones.length; i++) botones[i].className = botones[i].getAttribute('data-t') === tabActual ? 'on' : '';
    try { VISTAS[top.v](top.a); }
    catch (e) { $('vista').innerHTML = '<div class="card err">Error: ' + esc(e.message) + '</div>'; }
    Sync.pintar();
  }
  function titulo(t) { $('titulo').textContent = t; }
  function vista(html) { $('vista').innerHTML = html; }

  window.onBack = function () {
    if ($('modal').innerHTML) { cerrarModal(); return true; }
    if (pila.length > 1) { pila.pop(); pintar(); return true; }
    if (tabActual !== 'inicio') { App.tab('inicio'); return true; }
    return false;
  };
  window.onAppResume = function () {
    if (!pila.length) return;
    cache = null;
    if (!$('modal').innerHTML) pintar();
    Sync.enviar();
  };

  function modal(html) { $('modal').innerHTML = '<div class="modal-bg" onclick="if(event.target===this)App.cerrarModal()"><div class="modal">' + html + '</div></div>'; }
  function cerrarModal() { $('modal').innerHTML = ''; }

  // ---------------------------------------------------------------- vistas
  VISTAS.setup = function () {
    titulo('Bienvenido');
    vista(
      '<div class="card"><h3 style="margin-top:0">Respaldo en Google Sheets</h3>' +
      '<p class="muted">Cada cliente, préstamo y pago se guarda en este teléfono y además se copia a una hoja de Google Sheets como respaldo. ' +
      'Si la hoja ya tiene datos, se importarán y la app continuará desde ahí.</p>' +
      '<label>Dirección del script de la hoja (termina en /exec)</label>' +
      '<input id="sUrl" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" value="' + esc(urlScript()) + '">' +
      '<label>Clave de seguridad (opcional, la misma del script)</label>' +
      '<input id="sTok" placeholder="Dejar vacío si no puso clave" value="' + esc(token()) + '">' +
      '<div id="sMsg"></div>' +
      '<button class="btn" id="sBtn" onclick="App.conectar()">Conectar con la hoja</button>' +
      '<button class="btn sec" onclick="App.sinRespaldo()">Empezar sin respaldo por ahora</button></div>' +
      '<div class="card"><b>¿Cómo obtengo esa dirección?</b><ol class="pasos">' +
      '<li>Abra o cree su hoja en Google Sheets.</li>' +
      '<li>Menú <b>Extensiones → Apps Script</b>. Borre lo que haya y pegue el código <code>Codigo.gs</code> que viene con la app. Guarde.</li>' +
      '<li>Botón <b>Implementar → Nueva implementación</b> → tipo <b>Aplicación web</b>. Ejecutar como: <b>Yo</b>. Quién tiene acceso: <b>Cualquier persona</b>.</li>' +
      '<li>Autorice los permisos y copie la <b>URL de la aplicación web</b>. Pegue esa URL aquí.</li></ol></div>'
    );
  };

  VISTAS.inicio = function () {
    titulo('Mis Préstamos');
    var d = datos(), h = d.hoy;
    var activos = d.prestamos.filter(function (p) { return !p.st.saldado; });
    var calle = 0, atrasado = 0, nAtr = 0, porRecibir = 0;
    activos.forEach(function (p) {
      calle += p.st.capitalPendiente; atrasado += p.st.atraso; porRecibir += p.st.saldo;
      if (p.st.atraso > 0.009) nAtr++;
    });
    var mes = h.slice(0, 7), cobHoy = 0, cobMes = 0, intMes = 0;
    d.pagos.forEach(function (p) {
      if (Number(p.anulado)) return;
      if (p.fecha === h) cobHoy += num(p.monto);
      if (String(p.fecha).slice(0, 7) === mes) { cobMes += num(p.monto); intMes += num(p.interes) + num(p.mora); }
    });
    var recientes = d.pagos.filter(function (p) { return !Number(p.anulado); }).slice(0, 6);
    vista(
      '<div class="grid2">' +
      stat('Capital en la calle', fm(calle)) + stat('Préstamos activos', activos.length) +
      stat('Atrasado (' + nAtr + ')', fm(atrasado), atrasado > 0) + stat('Cobrado hoy', fm(cobHoy)) +
      stat('Cobrado este mes', fm(cobMes)) + stat('Ganancia del mes', fm(intMes)) +
      '</div>' +
      '<div class="card"><div class="row"><span class="k">Total por recibir (capital + atrasos)</span><span class="v">' + fm(porRecibir) + '</span></div>' +
      '<div class="row"><span class="k">Clientes registrados</span><span class="v">' + d.clientes.length + '</span></div></div>' +
      '<button class="btn" onclick="App.tab(\'cobros\')">Ver cobros pendientes</button>' +
      '<h2>Últimos pagos</h2>' +
      (recientes.length ? recientes.map(itemPago).join('') : '<div class="vacio">Aún no hay pagos registrados.</div>')
    );
  };
  function stat(k, v, alerta) { return '<div class="card stat' + (alerta ? ' alerta' : '') + '"><div class="k">' + k + '</div><div class="v">' + v + '</div></div>'; }
  function itemPago(p) {
    var d = datos(), c = d.cliById[p.cliente_id] || { nombre: '—' };
    return '<div class="item' + (Number(p.anulado) ? ' pago-anulado' : '') + '" onclick="App.ir(\'prestamo\',{id:\'' + p.prestamo_id + '\'})">' +
      '<div class="av">' + esc(iniciales(c.nombre)) + '</div><div class="tx"><div class="t1">' + esc(c.nombre) + '</div>' +
      '<div class="t2">' + fd(p.fecha) + ' · Interés ' + fm(p.interes) + (num(p.capital) ? ' · Capital ' + fm(p.capital) : '') + (num(p.mora) ? ' · Mora ' + fm(p.mora) : '') + '</div></div>' +
      '<div class="mt">' + fm(p.monto) + '</div></div>';
  }

  var filtroCobros = 'hoy';
  VISTAS.cobros = function () {
    titulo('Cobros');
    var d = datos(), h = d.hoy, semana = Calc.addDays(h, 7);
    var lista = d.prestamos.filter(function (p) {
      if (p.st.saldado) return false;
      if (filtroCobros === 'hoy') return p.st.atraso > 0.009;
      return p.st.atraso <= 0.009 && p.st.proximoPago && p.st.proximoPago <= semana;
    });
    lista.sort(function (a, b) { return filtroCobros === 'hoy' ? b.st.diasAtraso - a.st.diasAtraso : (a.st.proximoPago < b.st.proximoPago ? -1 : 1); });
    var total = lista.reduce(function (s, p) { return s + (filtroCobros === 'hoy' ? p.st.atraso : p.st.montoSugerido); }, 0);
    vista(
      '<div class="seg"><button class="' + (filtroCobros === 'hoy' ? 'on' : '') + '" onclick="App.filtroCobros(\'hoy\')">Para hoy y atrasados</button>' +
      '<button class="' + (filtroCobros === 'prox' ? 'on' : '') + '" onclick="App.filtroCobros(\'prox\')">Próximos 7 días</button></div>' +
      '<div class="card" style="margin-top:10px"><div class="row"><span class="k">' + lista.length + ' préstamo(s)</span><span class="v">' + fm(total) + '</span></div></div>' +
      (lista.length ? lista.map(function (p) {
        var s = p.st, monto = filtroCobros === 'hoy' ? s.atraso : s.montoSugerido, badge;
        if (filtroCobros === 'prox') badge = '<span class="badge b-gris">' + fd(s.proximoPago) + '</span>';
        else if (s.diasAtraso > 0) badge = '<span class="badge b-rojo">' + s.diasAtraso + ' día(s) de atraso</span>';
        else badge = '<span class="badge b-ambar">Vence hoy</span>';
        return '<div class="item" onclick="App.ir(\'prestamo\',{id:\'' + p.id + '\'})"><div class="av">' + esc(iniciales(p.cliente.nombre)) + '</div>' +
          '<div class="tx"><div class="t1">' + esc(p.cliente.nombre) + '</div><div class="t2">' + badge + ' ' + FQ(p.frecuencia).nombre +
          (s.cuotasAtrasadas > 1 ? ' · ' + s.cuotasAtrasadas + ' cuotas' : '') + '</div></div>' +
          '<div class="mt">' + fm(monto) + '<small>de ' + fm(s.saldo) + '</small></div></div>';
      }).join('') : '<div class="vacio">' + (filtroCobros === 'hoy' ? 'No hay cobros atrasados ni para hoy. 👍' : 'No hay pagos en los próximos 7 días.') + '</div>')
    );
  };

  var busqueda = '';
  VISTAS.clientes = function () {
    titulo('Clientes');
    var d = datos();
    vista(
      '<input class="search" id="buscar" placeholder="Buscar por nombre, cédula o teléfono" value="' + esc(busqueda) + '" oninput="App.buscar(this.value)">' +
      '<div id="listaCli"></div><button class="fab" onclick="App.ir(\'clienteForm\')">+</button>'
    );
    pintarListaClientes(d);
  };
  function pintarListaClientes(d) {
    var q = busqueda.toLowerCase().trim();
    var lista = d.clientes.filter(function (c) {
      return !q || [c.nombre, c.cedula, c.telefono].join(' ').toLowerCase().indexOf(q) >= 0;
    });
    $('listaCli').innerHTML = lista.length ? lista.map(function (c) {
      var ps = (d.prestPorCli[c.id] || []).filter(function (p) { return !p.st.saldado; });
      var debe = 0, atr = 0;
      var dias = 0;
      ps.forEach(function (p) { debe += p.st.saldo; atr += p.st.atraso; dias = Math.max(dias, p.st.diasAtraso); });
      var badge = atr > 0.009 ? (dias > 0 ? '<span class="badge b-rojo">Atrasado</span>' : '<span class="badge b-ambar">Cobrar hoy</span>') : ps.length ? '<span class="badge b-verde">Al día</span>' : '<span class="badge b-gris">Sin deuda</span>';
      return '<div class="item" onclick="App.ir(\'cliente\',{id:\'' + c.id + '\'})"><div class="av">' + esc(iniciales(c.nombre)) + '</div>' +
        '<div class="tx"><div class="t1">' + esc(c.nombre) + '</div><div class="t2">' + badge + ' ' + esc(c.telefono || '') + '</div></div>' +
        '<div class="mt">' + fm(debe) + '<small>' + ps.length + ' préstamo(s)</small></div></div>';
    }).join('') : '<div class="vacio">' + (q ? 'Ningún cliente coincide.' : 'Aún no hay clientes.<br>Toque <b>+</b> para agregar el primero.') + '</div>';
  }

  VISTAS.cliente = function (a) {
    var d = datos(), c = d.cliById[a.id];
    if (!c) { pila.pop(); return pintar(); }
    titulo(c.nombre);
    var ps = d.prestPorCli[c.id] || [];
    var debe = 0, atr = 0;
    ps.forEach(function (p) { if (!p.st.saldado) { debe += p.st.saldo; atr += p.st.atraso; } });
    var tel = String(c.telefono || '').replace(/[^\d+]/g, '');
    vista(
      '<div class="card"><div class="row"><span class="k">Cédula</span><span class="v">' + esc(c.cedula || '—') + '</span></div>' +
      '<div class="row"><span class="k">Teléfono</span><span class="v">' + esc(c.telefono || '—') + '</span></div>' +
      '<div class="row"><span class="k">Dirección</span><span class="v">' + esc(c.direccion || '—') + '</span></div>' +
      (c.notas ? '<div class="row"><span class="k">Notas</span><span class="v">' + esc(c.notas) + '</span></div>' : '') +
      '<div class="row"><span class="k">Debe en total</span><span class="v">' + fm(debe) + '</span></div>' +
      '<div class="row"><span class="k">Atrasado</span><span class="v" style="color:' + (atr > 0.009 ? 'var(--rojo)' : 'inherit') + '">' + fm(atr) + '</span></div>' +
      '<div class="acciones">' +
      (tel ? '<button onclick="App.abrir(\'tel:' + tel + '\')">📞 Llamar</button><button onclick="App.abrir(\'https://wa.me/' + waNum(tel) + '\')">💬 WhatsApp</button>' : '') +
      '<button onclick="App.ir(\'clienteForm\',{id:\'' + c.id + '\'})">✏️ Editar</button></div></div>' +
      '<button class="btn" onclick="App.ir(\'prestamoForm\',{cliente:\'' + c.id + '\'})">+ Nuevo préstamo</button>' +
      '<h2>Préstamos</h2>' + (ps.length ? ps.map(itemPrestamo).join('') : '<div class="vacio">Este cliente no tiene préstamos.</div>')
    );
  };
  function waNum(tel) {
    var t = tel.replace(/\D/g, '');
    return t.length === 10 ? '1' + t : t; // República Dominicana / NANP: agrega código de país 1
  }
  function itemPrestamo(p) {
    var s = p.st, badge;
    if (s.saldado) badge = '<span class="badge b-gris">Saldado</span>';
    else if (s.atraso > 0.009) badge = '<span class="badge b-rojo">Atrasado ' + fm(s.atraso) + '</span>';
    else badge = '<span class="badge b-verde">Al día</span>';
    return '<div class="item" onclick="App.ir(\'prestamo\',{id:\'' + p.id + '\'})"><div class="tx">' +
      '<div class="t1">' + fm(p.monto) + ' · ' + num(p.tasa) + '% mensual</div>' +
      '<div class="t2">' + (p.modalidad === 'cuota' ? 'Cuota fija' : 'Rédito') + ' ' + FQ(p.frecuencia).nombre.toLowerCase() + ' · desde ' + fd(p.fecha_inicio) + '</div>' +
      '<div class="t2">' + badge + '</div></div><div class="mt">' + fm(s.saldo) + '<small>saldo</small></div></div>';
  }

  VISTAS.clienteForm = function (a) {
    var c = a.id ? datos().cliById[a.id] : {};
    titulo(a.id ? 'Editar cliente' : 'Nuevo cliente');
    vista(
      '<div class="card"><label>Nombre completo *</label><input id="cNom" value="' + esc(c.nombre) + '">' +
      '<label>Cédula</label><input id="cCed" value="' + esc(c.cedula) + '">' +
      '<label>Teléfono</label><input id="cTel" type="tel" value="' + esc(c.telefono) + '">' +
      '<label>Dirección</label><input id="cDir" value="' + esc(c.direccion) + '">' +
      '<label>Notas (referencias, garante, etc.)</label><textarea id="cNot">' + esc(c.notas) + '</textarea>' +
      '<div id="cErr" class="err"></div>' +
      '<button class="btn" onclick="App.guardarCliente(\'' + (a.id || '') + '\')">Guardar</button></div>'
    );
    if (!a.id) setTimeout(function () { var el = $('cNom'); if (el) el.focus(); }, 100);
  };

  VISTAS.prestamoForm = function (a) {
    var d = datos();
    titulo('Nuevo préstamo');
    var opts = d.clientes.map(function (c) { return '<option value="' + c.id + '"' + (c.id === a.cliente ? ' selected' : '') + '>' + esc(c.nombre) + '</option>'; }).join('');
    if (!opts) { vista('<div class="vacio">Primero registre un cliente.</div><button class="btn" onclick="App.reemplazar(\'clienteForm\')">Agregar cliente</button>'); return; }
    vista(
      '<div class="card"><label>Cliente</label><select id="pCli">' + opts + '</select>' +
      '<label>Monto prestado (' + MONEDA + ')</label><input id="pMon" type="number" inputmode="decimal" placeholder="0.00" oninput="App.previa()">' +
      '<label>Rédito / interés mensual (%)</label><input id="pTas" type="number" inputmode="decimal" placeholder="Ej. 10" value="' + esc(cfg('tasa_def', '10')) + '" oninput="App.previa()">' +
      '<label>Frecuencia de pago</label><div class="seg" id="pFre">' +
      ['diario', 'semanal', 'quincenal', 'mensual'].map(function (f) { return '<button data-v="' + f + '" class="' + (f === 'mensual' ? 'on' : '') + '" onclick="App.seg(\'pFre\',this)">' + Calc.FREQ[f].nombre + '</button>'; }).join('') + '</div>' +
      '<label>Forma de pago</label><div class="seg" id="pMod">' +
      '<button data-v="redito" class="on" onclick="App.seg(\'pMod\',this)">Solo rédito + abonos</button>' +
      '<button data-v="cuota" onclick="App.seg(\'pMod\',this)">Cuota fija</button></div>' +
      '<div id="pCuoBox" style="display:none"><label>Número de cuotas</label><input id="pCuo" type="number" inputmode="numeric" value="12" oninput="App.previa()"></div>' +
      '<label>Fecha del préstamo</label><input id="pFec" type="date" value="' + hoy() + '" onchange="App.previa()">' +
      '<label>Notas / garantía</label><textarea id="pNot"></textarea>' +
      '<div id="pPrev" class="preview"></div><div id="pErr" class="err"></div>' +
      '<button class="btn" onclick="App.guardarPrestamo()">Registrar préstamo</button></div>'
    );
    App.previa();
  };
  function segVal(id) { var b = document.querySelector('#' + id + ' button.on'); return b ? b.getAttribute('data-v') : ''; }
  function leerPrestamo() {
    return {
      cliente_id: $('pCli').value, monto: num($('pMon').value), tasa: num($('pTas').value),
      frecuencia: segVal('pFre'), modalidad: segVal('pMod'), cuotas: parseInt($('pCuo').value, 10) || 0,
      fecha_inicio: $('pFec').value || hoy(), notas: $('pNot').value.trim()
    };
  }

  VISTAS.prestamo = function (a) {
    var d = datos(), p = null;
    d.prestamos.forEach(function (x) { if (x.id === a.id) p = x; });
    if (!p) { pila.pop(); return pintar(); }
    var s = p.st, F = FQ(p.frecuencia);
    titulo(p.cliente.nombre);
    var pagos = d.pagosPorPrest[p.id] || [];
    var filas = [
      ['Monto prestado', fm(p.monto)], ['Fecha', fd(p.fecha_inicio)],
      ['Tasa', num(p.tasa) + '% mensual (' + r2(Calc.tasaPeriodo(p) * 100) + '% por ' + F.nombre.toLowerCase().replace('diario', 'día').replace('semanal', 'semana').replace('quincenal', 'quincena').replace('mensual', 'mes') + ')'],
      ['Forma de pago', (p.modalidad === 'cuota' ? 'Cuota fija ' : 'Rédito ') + F.nombre.toLowerCase()]
    ];
    if (p.modalidad === 'cuota') {
      filas.push(['Cuota', fm(s.cuota)], ['Total a pagar', fm(s.totalAPagar)], ['Cuotas pagadas', s.cuotasPagadas + ' de ' + s.numCuotas]);
    } else {
      filas.push(['Rédito por período', fm(s.reditoPeriodo)], ['Rédito pendiente', s.interesPendiente < 0 ? fm(-s.interesPendiente) + ' adelantado' : fm(s.interesPendiente)]);
    }
    filas.push(['Capital pendiente', fm(s.capitalPendiente)], ['Total pagado', fm(s.pagadoTotal)], ['Ganancia cobrada', fm(s.pagadoInteres + s.pagadoMora)]);
    if (!s.saldado) filas.push(['Próximo pago', fd(s.proximoPago)]);
    var estadoHtml = s.saldado ? '<span class="badge b-gris">Saldado</span>' :
      s.atraso > 0.009 ? '<span class="badge b-rojo">Atrasado ' + fm(s.atraso) + (s.diasAtraso ? ' · ' + s.diasAtraso + ' días' : ' · vence hoy') + '</span>' : '<span class="badge b-verde">Al día</span>';
    vista(
      '<div class="card"><div class="row"><span class="k">Estado</span><span class="v">' + estadoHtml + '</span></div>' +
      '<div class="row"><span class="k"><b>Saldo para liquidar</b></span><span class="v" style="font-size:18px">' + fm(s.saldo) + '</span></div>' +
      filas.map(function (f) { return '<div class="row"><span class="k">' + f[0] + '</span><span class="v">' + f[1] + '</span></div>'; }).join('') +
      (p.notas ? '<div class="row"><span class="k">Notas</span><span class="v">' + esc(p.notas) + '</span></div>' : '') + '</div>' +
      (s.saldado ? '' : '<button class="btn" onclick="App.formPago(\'' + p.id + '\')">Registrar pago</button>') +
      '<div class="btns"><button class="btn sec" onclick="App.ir(\'cliente\',{id:\'' + p.cliente_id + '\'})">Ver cliente</button>' +
      '<button class="btn sec" onclick="App.estadoCuenta(\'' + p.id + '\')">Enviar estado</button></div>' +
      '<h2>Pagos (' + pagos.filter(function (x) { return !Number(x.anulado); }).length + ')</h2>' +
      (pagos.length ? pagos.map(function (x) {
        return '<div class="item' + (Number(x.anulado) ? ' pago-anulado' : '') + '" onclick="App.opcionesPago(\'' + x.id + '\')"><div class="tx">' +
          '<div class="t1">' + fd(x.fecha) + (Number(x.anulado) ? ' (anulado)' : '') + '</div>' +
          '<div class="t2">Interés ' + fm(x.interes) + ' · Capital ' + fm(x.capital) + (num(x.mora) ? ' · Mora ' + fm(x.mora) : '') + (x.nota ? ' · ' + esc(x.nota) : '') + '</div></div>' +
          '<div class="mt">' + fm(x.monto) + '</div></div>';
      }).join('') : '<div class="vacio">Sin pagos todavía.</div>') +
      '<button class="btn peligro" onclick="App.anularPrestamo(\'' + p.id + '\')">Eliminar préstamo</button>'
    );
  };

  VISTAS.ajustes = function () {
    titulo('Ajustes');
    var url = urlScript(), ult = cfg('ultimo_respaldo', '');
    vista(
      '<h2>Respaldo en Google Sheets</h2><div class="card">' +
      '<div class="row"><span class="k">Estado</span><span class="v">' + (url ? 'Conectado' : 'Sin conectar') + '</span></div>' +
      '<div class="row"><span class="k">Último respaldo</span><span class="v">' + (ult ? ult.slice(0, 16).replace('T', ' ') + ' UTC' : '—') + '</span></div>' +
      '<div class="row"><span class="k">Cambios por respaldar</span><span class="v">' + Sync.pendientes() + '</span></div>' +
      (Sync.ultimoError ? '<div class="err">Último error: ' + esc(Sync.ultimoError) + '</div>' : '') +
      '<label>Dirección del script (/exec)</label><input id="aUrl" value="' + esc(url) + '" autocomplete="off">' +
      '<label>Clave de seguridad</label><input id="aTok" value="' + esc(token()) + '">' +
      '<button class="btn sec" onclick="App.guardarConexion()">Guardar dirección</button>' +
      '<button class="btn" onclick="App.respaldarAhora()" ' + (url ? '' : 'disabled') + '>Respaldar ahora</button>' +
      '<button class="btn sec" onclick="App.respaldoCompleto()" ' + (url ? '' : 'disabled') + '>Reescribir la hoja con todos los datos</button>' +
      '<button class="btn peligro" onclick="App.restaurar()" ' + (url ? '' : 'disabled') + '>Restaurar desde la hoja</button></div>' +
      '<h2>Preferencias</h2><div class="card">' +
      '<label>Símbolo de moneda</label><input id="aMon" value="' + esc(MONEDA) + '">' +
      '<label>Tasa mensual por defecto (%)</label><input id="aTas" type="number" inputmode="decimal" value="' + esc(cfg('tasa_def', '10')) + '">' +
      '<label>Nombre del negocio (aparece en recibos)</label><input id="aNeg" value="' + esc(cfg('negocio', '')) + '">' +
      '<button class="btn" onclick="App.guardarPrefs()">Guardar preferencias</button></div>' +
      '<p class="muted" style="text-align:center">Mis Préstamos 1.0 · Datos guardados en este teléfono y respaldados en su hoja.</p>'
    );
  };

  // ---------------------------------------------------------------- acciones
  var App = window.App = {
    ir: ir, reemplazar: reemplazar, cerrarModal: cerrarModal,
    tab: function (t) { tabActual = t; pila = [{ v: t, a: {} }]; pintar(); window.scrollTo(0, 0); },
    abrir: function (url) { A.openUrl(url); },
    filtroCobros: function (f) { filtroCobros = f; pintar(); },
    buscar: function (v) { busqueda = v; pintarListaClientes(datos()); },
    seg: function (id, btn) {
      var bs = document.querySelectorAll('#' + id + ' button');
      for (var i = 0; i < bs.length; i++) bs[i].className = '';
      btn.className = 'on';
      if (id === 'pMod') $('pCuoBox').style.display = btn.getAttribute('data-v') === 'cuota' ? '' : 'none';
      App.previa();
    },

    conectar: function () {
      var url = $('sUrl').value.trim(), tok = $('sTok').value.trim(), msg = $('sMsg');
      if (/docs\.google\.com\/spreadsheets/.test(url)) {
        msg.innerHTML = '<div class="err">Esa es la dirección de la hoja. Se necesita la del script de la hoja (termina en <b>/exec</b>). Siga los pasos de abajo.</div>'; return;
      }
      if (!/^https:\/\/script\.google(usercontent)?\.com\/.+/.test(url)) {
        msg.innerHTML = '<div class="err">La dirección debe empezar con https://script.google.com/ y terminar en /exec</div>'; return;
      }
      setCfg('script_url', url); setCfg('token', tok);
      $('sBtn').disabled = true; msg.innerHTML = '<p class="muted">Conectando con la hoja…</p>';
      Sync.descargar(url).then(function (data) {
        var n = contar(data);
        if (n.c + n.p + n.g > 0) {
          msg.innerHTML = '';
          modal('<h3>La hoja ya tiene datos</h3><p>Se encontraron <b>' + n.c + '</b> clientes, <b>' + n.p + '</b> préstamos y <b>' + n.g + '</b> pagos.</p>' +
            '<p class="muted">Se importarán a este teléfono y la app continuará llevando esas cuentas.</p>' +
            '<button class="btn" id="mImp">Importar y continuar</button>');
          $('mImp').onclick = function () {
            try { Sync.importar(data); } catch (e) { toast('Error al importar: ' + e.message, 5000); return; }
            cerrarModal(); terminarSetup('Datos importados: ' + n.c + ' clientes, ' + n.p + ' préstamos.');
          };
        } else {
          // Hoja vacía: se sube lo que haya en el teléfono (si hay algo).
          Sync.respaldoCompleto().then(function () { terminarSetup('Conectado. La hoja está lista para el respaldo.'); })
            .catch(function (e) { msg.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; $('sBtn').disabled = false; });
        }
      }).catch(function (e) {
        msg.innerHTML = '<div class="err">' + esc(e.message) + '</div>'; $('sBtn').disabled = false;
      });
    },
    sinRespaldo: function () { terminarSetup('Puede conectar la hoja luego en Ajustes.'); },

    guardarCliente: function (id) {
      var nom = $('cNom').value.trim();
      if (!nom) { $('cErr').textContent = 'Escriba el nombre del cliente.'; return; }
      var c = id ? JSON.parse(JSON.stringify(datos().cliById[id])) : { id: uid() };
      c.nombre = nom; c.cedula = $('cCed').value.trim(); c.telefono = $('cTel').value.trim();
      c.direccion = $('cDir').value.trim(); c.notas = $('cNot').value.trim();
      guardar('clientes', c);
      toast('Cliente guardado');
      if (id) { pila.pop(); pintar(); } else reemplazar('cliente', { id: c.id });
    },

    previa: function () {
      if (!$('pPrev')) return;
      var p = leerPrestamo();
      $('pCuoBox').style.display = p.modalidad === 'cuota' ? '' : 'none';
      if (!p.monto || !p.tasa) { $('pPrev').innerHTML = 'Escriba el monto y la tasa para ver el cálculo.'; return; }
      var F = FQ(p.frecuencia), html;
      if (p.modalidad === 'cuota') {
        var ci = Calc.cuotaInfo(p);
        html = 'Cuota ' + F.nombre.toLowerCase() + ': <b>' + fm(ci.cuota) + '</b> × ' + ci.n + '<br>Interés total: <b>' + fm(ci.interesTotal) + '</b> (' + r2(ci.meses) + ' meses)<br>' +
          'Total a cobrar: <b>' + fm(ci.total) + '</b><br>Primer pago: <b>' + fd(Calc.dueDate(p, 1)) + '</b> · Último: <b>' + fd(Calc.dueDate(p, ci.n)) + '</b>';
      } else {
        var rp = p.monto * Calc.tasaPeriodo(p);
        html = 'Rédito ' + F.nombre.toLowerCase() + ': <b>' + fm(rp) + '</b> (' + r2(Calc.tasaPeriodo(p) * 100) + '% por período)<br>' +
          'Equivale a <b>' + fm(p.monto * p.tasa / 100) + '</b> al mes.<br>Primer pago: <b>' + fd(Calc.dueDate(p, 1)) + '</b><br>' +
          '<span class="muted">El capital se mantiene hasta que el cliente lo abone; el rédito baja con cada abono.</span>';
      }
      $('pPrev').innerHTML = html;
    },
    guardarPrestamo: function () {
      var p = leerPrestamo(), err = $('pErr');
      if (p.monto <= 0) { err.textContent = 'Escriba el monto prestado.'; return; }
      if (p.tasa < 0) { err.textContent = 'La tasa no puede ser negativa.'; return; }
      if (p.modalidad === 'cuota' && p.cuotas < 1) { err.textContent = 'Indique el número de cuotas.'; return; }
      if (p.modalidad !== 'cuota') p.cuotas = 0;
      p.id = uid(); p.estado = 'activo';
      guardar('prestamos', p);
      toast('Préstamo registrado');
      reemplazar('prestamo', { id: p.id });
    },
    anularPrestamo: function (id) {
      modal('<h3>¿Eliminar este préstamo?</h3><p class="muted">Se marcará como anulado (también en la hoja) y dejará de contar en los totales. Use esto solo si fue un error.</p>' +
        '<div class="btns"><button class="btn sec" onclick="App.cerrarModal()">Cancelar</button><button class="btn peligro" id="mOk">Eliminar</button></div>');
      $('mOk').onclick = function () {
        var p = DB.q('SELECT * FROM prestamos WHERE id=?', [id])[0];
        p.estado = 'anulado'; guardar('prestamos', p);
        cerrarModal(); pila.pop(); pintar(); toast('Préstamo eliminado');
      };
    },

    formPago: function (id) {
      var d = datos(), p = null;
      d.prestamos.forEach(function (x) { if (x.id === id) p = x; });
      var s = p.st, html = '<h3>Registrar pago</h3><p class="muted">' + esc(p.cliente.nombre) + ' · Saldo ' + fm(s.saldo) + '</p>' +
        '<label>Fecha</label><input id="gFec" type="date" value="' + d.hoy + '">';
      if (p.modalidad === 'cuota') {
        html += '<label>Monto recibido</label><input id="gMon" type="number" inputmode="decimal" value="' + r2(s.montoSugerido) + '" oninput="App.previaPago(\'' + id + '\')">' +
          '<div class="acciones"><button onclick="App.fijar(\'gMon\',' + s.cuota + ')">1 cuota</button>' +
          (s.atraso > 0.009 ? '<button onclick="App.fijar(\'gMon\',' + s.atraso + ')">Todo lo atrasado</button>' : '') +
          '<button onclick="App.fijar(\'gMon\',' + s.saldo + ')">Saldar</button></div>';
      } else {
        var sug = s.interesPendiente > 0.009 ? s.interesPendiente : s.reditoPeriodo;
        html += '<label>Rédito / interés</label><input id="gInt" type="number" inputmode="decimal" value="' + r2(sug) + '" oninput="App.previaPago(\'' + id + '\')">' +
          '<label>Abono a capital</label><input id="gCap" type="number" inputmode="decimal" value="0" oninput="App.previaPago(\'' + id + '\')">' +
          '<div class="acciones"><button onclick="App.fijar(\'gInt\',' + s.reditoPeriodo + ')">1 rédito</button>' +
          '<button onclick="App.fijar(\'gInt\',' + Math.max(0, s.interesPendiente) + ');App.fijar(\'gCap\',' + s.capitalPendiente + ')">Saldar todo</button></div>';
      }
      html += '<label>Mora / recargo (opcional)</label><input id="gMor" type="number" inputmode="decimal" value="0" oninput="App.previaPago(\'' + id + '\')">' +
        '<label>Nota</label><input id="gNot" placeholder="Opcional">' +
        '<div id="gPrev" class="preview"></div><div id="gErr" class="err"></div>' +
        '<div class="btns"><button class="btn sec" onclick="App.cerrarModal()">Cancelar</button><button class="btn" onclick="App.guardarPago(\'' + id + '\')">Guardar pago</button></div>';
      modal(html);
      App.previaPago(id);
    },
    fijar: function (campo, v) { $(campo).value = r2(v); var m = /gMon|gInt|gCap/.test(campo); if (m) App.previaPago(App._pagoId); },
    _pagoId: null,
    _calcPago: function (id) {
      var d = datos(), p = null;
      d.prestamos.forEach(function (x) { if (x.id === id) p = x; });
      var mora = num($('gMor').value), interes, capital, total;
      if (p.modalidad === 'cuota') {
        var neto = num($('gMon').value);
        var rep = Calc.repartirCuota(p, neto);
        interes = rep.interes; capital = rep.capital; total = r2(neto + mora);
      } else {
        interes = r2(num($('gInt').value)); capital = r2(num($('gCap').value)); total = r2(interes + capital + mora);
      }
      return { p: p, interes: interes, capital: capital, mora: r2(mora), total: total };
    },
    previaPago: function (id) {
      App._pagoId = id;
      var c = App._calcPago(id), s = c.p.st;
      var nuevoCap = r2(s.capitalPendiente - c.capital);
      $('gPrev').innerHTML = 'Total recibido: <b>' + fm(c.total) + '</b><br>Interés ' + fm(c.interes) + ' · Capital ' + fm(c.capital) + (c.mora ? ' · Mora ' + fm(c.mora) : '') +
        '<br>Capital después del pago: <b>' + fm(Math.max(0, nuevoCap)) + '</b>' +
        (c.p.modalidad === 'cuota' ? '<br>Saldo después del pago: <b>' + fm(Math.max(0, s.saldo - (c.total - c.mora))) + '</b>' : '<br>Nuevo rédito por período: <b>' + fm(Math.max(0, nuevoCap) * Calc.tasaPeriodo(c.p)) + '</b>');
    },
    guardarPago: function (id) {
      var c = App._calcPago(id), s = c.p.st, err = $('gErr');
      if (c.total <= 0) { err.textContent = 'El pago debe ser mayor que cero.'; return; }
      if (c.interes < 0 || c.capital < 0 || c.mora < 0) { err.textContent = 'Los montos no pueden ser negativos.'; return; }
      if (c.capital > s.capitalPendiente + 0.01) { err.textContent = 'El abono a capital (' + fm(c.capital) + ') es mayor que el capital pendiente (' + fm(s.capitalPendiente) + ').'; return; }
      if (c.p.modalidad === 'cuota' && c.total - c.mora > s.saldo + 0.01) { err.textContent = 'El monto es mayor que el saldo (' + fm(s.saldo) + ').'; return; }
      var pago = {
        id: uid(), prestamo_id: id, cliente_id: c.p.cliente_id, fecha: $('gFec').value || hoy(),
        monto: c.total, interes: c.interes, capital: c.capital, mora: c.mora, nota: $('gNot').value.trim(), anulado: 0
      };
      guardar('pagos', pago);
      cerrarModal(); pintar();
      var st = null; datos().prestamos.forEach(function (x) { if (x.id === id) st = x.st; });
      modal('<h3>✓ Pago registrado</h3><p>' + esc(c.p.cliente.nombre) + ' pagó <b>' + fm(pago.monto) + '</b>.</p>' +
        '<p class="muted">Saldo pendiente: ' + fm(st ? st.saldo : 0) + (st && st.saldado ? ' — ¡Préstamo saldado!' : '') + '</p>' +
        '<div class="btns"><button class="btn sec" onclick="App.cerrarModal()">Cerrar</button><button class="btn" onclick="App.recibo(\'' + pago.id + '\')">Enviar recibo</button></div>');
    },
    recibo: function (pagoId) {
      var d = datos(), pg = null, p = null;
      d.pagos.forEach(function (x) { if (x.id === pagoId) pg = x; });
      d.prestamos.forEach(function (x) { if (x.id === pg.prestamo_id) p = x; });
      var neg = cfg('negocio', '');
      var t = (neg ? neg + '\n' : '') + 'RECIBO DE PAGO\n' + 'Cliente: ' + p.cliente.nombre + '\nFecha: ' + fd(pg.fecha) +
        '\nMonto recibido: ' + fm(pg.monto) + '\n  Interés: ' + fm(pg.interes) + '\n  Capital: ' + fm(pg.capital) + (num(pg.mora) ? '\n  Mora: ' + fm(pg.mora) : '') +
        '\nCapital pendiente: ' + fm(p.st.capitalPendiente) + '\nSaldo para liquidar: ' + fm(p.st.saldo) +
        (p.st.proximoPago ? '\nPróximo pago: ' + fd(p.st.proximoPago) : '\nPRÉSTAMO SALDADO') + '\n\nGracias por su pago.';
      A.shareText(t);
    },
    estadoCuenta: function (id) {
      var d = datos(), p = null;
      d.prestamos.forEach(function (x) { if (x.id === id) p = x; });
      var s = p.st, neg = cfg('negocio', '');
      var t = (neg ? neg + '\n' : '') + 'ESTADO DE CUENTA al ' + fd(d.hoy) + '\nCliente: ' + p.cliente.nombre +
        '\nPréstamo: ' + fm(p.monto) + ' del ' + fd(p.fecha_inicio) + '\nCapital pendiente: ' + fm(s.capitalPendiente) +
        (s.atraso > 0.009 ? '\nAtrasado: ' + fm(s.atraso) : '\nAl día') + '\nSaldo para liquidar: ' + fm(s.saldo) +
        (s.proximoPago ? '\nPróximo pago: ' + fd(s.proximoPago) + ' (' + fm(s.montoSugerido) + ')' : '');
      A.shareText(t);
    },
    opcionesPago: function (pagoId) {
      var pg = DB.q('SELECT * FROM pagos WHERE id=?', [pagoId])[0];
      if (Number(pg.anulado)) { toast('Este pago está anulado'); return; }
      modal('<h3>Pago del ' + fd(pg.fecha) + '</h3><p>' + fm(pg.monto) + ' · Interés ' + fm(pg.interes) + ' · Capital ' + fm(pg.capital) + '</p>' +
        '<button class="btn" onclick="App.recibo(\'' + pagoId + '\')">Enviar recibo</button>' +
        '<button class="btn peligro" id="mAnu">Anular este pago</button><button class="btn sec" onclick="App.cerrarModal()">Cerrar</button>');
      $('mAnu').onclick = function () {
        pg.anulado = 1; guardar('pagos', pg);
        var pr = DB.q('SELECT * FROM prestamos WHERE id=?', [pg.prestamo_id])[0];
        if (pr && pr.estado === 'saldado') { pr.estado = 'activo'; guardar('prestamos', pr); }
        cerrarModal(); pintar(); toast('Pago anulado');
      };
    },

    guardarConexion: function () {
      var url = $('aUrl').value.trim();
      if (url && !/^https:\/\/script\.google(usercontent)?\.com\/.+/.test(url)) { toast('La dirección debe ser la del script (https://script.google.com/…/exec)', 4000); return; }
      setCfg('script_url', url); setCfg('token', $('aTok').value.trim());
      toast('Dirección guardada'); pintar(); Sync.enviar();
    },
    respaldarAhora: function () {
      toast('Respaldando…');
      Sync.enviar().then(function () { pintar(); toast(Sync.ultimoError ? 'Error: ' + Sync.ultimoError : 'Respaldo al día', 4000); });
    },
    respaldoCompleto: function () {
      modal('<h3>Reescribir la hoja</h3><p class="muted">Se borrarán las pestañas Clientes, Prestamos y Pagos de la hoja y se escribirán de nuevo con todos los datos de este teléfono.</p>' +
        '<div class="btns"><button class="btn sec" onclick="App.cerrarModal()">Cancelar</button><button class="btn" id="mOk">Reescribir</button></div>');
      $('mOk').onclick = function () {
        this.disabled = true; this.textContent = 'Enviando…';
        Sync.respaldoCompleto().then(function () { cerrarModal(); pintar(); toast('Hoja actualizada con todos los datos'); })
          .catch(function (e) { cerrarModal(); toast('Error: ' + e.message, 5000); });
      };
    },
    restaurar: function () {
      var pend = Sync.pendientes();
      modal('<h3>Restaurar desde la hoja</h3><p class="muted">Los datos de este teléfono se reemplazarán por los de la hoja.' +
        (pend ? ' <b style="color:var(--rojo)">Hay ' + pend + ' cambio(s) que aún no se han respaldado y se perderán.</b>' : '') + '</p>' +
        '<div class="btns"><button class="btn sec" onclick="App.cerrarModal()">Cancelar</button><button class="btn peligro" id="mOk">Restaurar</button></div>');
      $('mOk').onclick = function () {
        this.disabled = true; this.textContent = 'Descargando…';
        Sync.descargar(urlScript()).then(function (data) {
          Sync.importar(data); var n = contar(data);
          cerrarModal(); pintar(); toast('Restaurado: ' + n.c + ' clientes, ' + n.p + ' préstamos, ' + n.g + ' pagos', 4000);
        }).catch(function (e) { cerrarModal(); toast('Error: ' + e.message, 5000); });
      };
    },
    guardarPrefs: function () {
      MONEDA = $('aMon').value.trim() || 'RD$';
      setCfg('moneda', MONEDA); setCfg('tasa_def', num($('aTas').value)); setCfg('negocio', $('aNeg').value.trim());
      toast('Preferencias guardadas'); pintar();
    }
  };

  function terminarSetup(msg) {
    setCfg('setup_done', '1');
    cache = null;
    App.tab('inicio');
    if (msg) toast(msg, 4000);
    Sync.enviar();
  }

  // ---------------------------------------------------------------- arranque
  try {
    crearEsquema();
    MONEDA = cfg('moneda', 'RD$') || 'RD$';
    if (cfg('setup_done', '') !== '1') { pila = [{ v: 'setup', a: {} }]; pintar(); }
    else { App.tab('inicio'); Sync.enviar(); }
  } catch (e) {
    document.body.innerHTML = '<div style="padding:20px;color:#B42318">Error al iniciar: ' + esc(e.message) + '</div>';
  }
})();
