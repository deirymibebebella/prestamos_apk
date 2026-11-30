/*
 * Cálculos de préstamos (funciones puras, sin acceso a base de datos).
 *
 * Modalidades:
 *  - "redito": el cliente paga el rédito (interés) de cada período sobre el
 *    capital pendiente; el capital se abona cuando quiera / pueda.
 *  - "cuota":  cuota fija. Interés total = monto × tasa mensual × meses del plazo.
 *    Cuota = (monto + interés total) / número de cuotas.
 *
 * La tasa es SIEMPRE mensual (%). Por período:
 *  diario = tasa/30, semanal = tasa/4, quincenal = tasa/2, mensual = tasa.
 */
var Calc = (function () {
  var FREQ = {
    diario:    { dias: 1,  factor: 1 / 30, nombre: 'Diario',    plural: 'días' },
    semanal:   { dias: 7,  factor: 1 / 4,  nombre: 'Semanal',   plural: 'semanas' },
    quincenal: { dias: 15, factor: 1 / 2,  nombre: 'Quincenal', plural: 'quincenas' },
    mensual:   { dias: 0,  factor: 1,      nombre: 'Mensual',   plural: 'meses' }
  };

  function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  // Fechas como texto 'YYYY-MM-DD', trabajadas en UTC para evitar desfases de zona horaria.
  function parse(d) {
    var p = String(d).slice(0, 10).split('-');
    return Date.UTC(+p[0], +p[1] - 1, +p[2]);
  }
  function fmt(ms) {
    var d = new Date(ms);
    return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
  }
  function addMonths(dateStr, n) {
    var p = String(dateStr).slice(0, 10).split('-');
    var y = +p[0], m = +p[1] - 1 + n, day = +p[2];
    var last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return fmt(Date.UTC(y, m, Math.min(day, last)));
  }
  function addDays(dateStr, n) { return fmt(parse(dateStr) + n * 86400000); }
  function diffDays(a, b) { return Math.round((parse(b) - parse(a)) / 86400000); }

  /** Fecha de vencimiento del período k (k = 1 es el primer pago). */
  function dueDate(loan, k) {
    var f = FREQ[loan.frecuencia];
    if (!f || loan.frecuencia === 'mensual') return addMonths(loan.fecha_inicio, k);
    return addDays(loan.fecha_inicio, k * f.dias);
  }

  /** Cantidad de vencimientos ocurridos hasta 'hoy' (incluido). */
  function periodsDue(loan, hoy) {
    if (hoy < loan.fecha_inicio) return 0;
    var f = FREQ[loan.frecuencia];
    var k;
    if (!f || loan.frecuencia === 'mensual') {
      var a = loan.fecha_inicio.split('-'), b = hoy.split('-');
      k = (+b[0] - +a[0]) * 12 + (+b[1] - +a[1]) + 1;
      while (k > 0 && dueDate(loan, k) > hoy) k--;
    } else {
      k = Math.floor(diffDays(loan.fecha_inicio, hoy) / f.dias);
    }
    return Math.max(0, k);
  }

  function tasaPeriodo(loan) {
    var f = FREQ[loan.frecuencia] || FREQ.mensual;
    return (Number(loan.tasa) || 0) / 100 * f.factor;
  }

  /** Datos de cuota fija. */
  function cuotaInfo(loan) {
    var f = FREQ[loan.frecuencia] || FREQ.mensual;
    var n = Math.max(1, parseInt(loan.cuotas, 10) || 1);
    var meses = n * f.factor;
    var interesTotal = (Number(loan.monto) || 0) * (Number(loan.tasa) || 0) / 100 * meses;
    var total = (Number(loan.monto) || 0) + interesTotal;
    return { n: n, meses: meses, interesTotal: r2(interesTotal), total: r2(total), cuota: r2(total / n) };
  }

  /**
   * Estado completo de un préstamo a la fecha 'hoy'.
   * pagos: lista de pagos NO anulados de ese préstamo {fecha, monto, interes, capital, mora}
   */
  function estado(loan, pagos, hoy) {
    pagos = (pagos || []).slice().sort(function (a, b) { return a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0; });
    var monto = Number(loan.monto) || 0;
    var pagadoTotal = 0, pagadoInteres = 0, pagadoCapital = 0, pagadoMora = 0;
    pagos.forEach(function (p) {
      pagadoTotal += Number(p.monto) || 0;
      pagadoInteres += Number(p.interes) || 0;
      pagadoCapital += Number(p.capital) || 0;
      pagadoMora += Number(p.mora) || 0;
    });
    var K = periodsDue(loan, hoy);
    var res = {
      modalidad: loan.modalidad, periodosVencidos: K,
      pagadoTotal: r2(pagadoTotal), pagadoInteres: r2(pagadoInteres),
      pagadoCapital: r2(pagadoCapital), pagadoMora: r2(pagadoMora),
      ultimoPago: pagos.length ? pagos[pagos.length - 1].fecha : null
    };

    if (loan.modalidad === 'cuota') {
      var ci = cuotaInfo(loan);
      var pagadoCuotas = pagadoTotal - pagadoMora; // la mora no abona a la deuda
      var vencidas = Math.min(K, ci.n);
      var vencido = vencidas * ci.cuota;
      var cuotasPagadas = Math.floor((pagadoCuotas + 0.005) / ci.cuota);
      var saldo = r2(Math.max(0, ci.total - pagadoCuotas));
      res.cuota = ci.cuota;
      res.totalAPagar = ci.total;
      res.interesTotal = ci.interesTotal;
      res.numCuotas = ci.n;
      res.cuotasPagadas = Math.min(cuotasPagadas, ci.n);
      res.saldo = saldo;
      res.capitalPendiente = r2(Math.max(0, monto - pagadoCapital));
      res.atraso = r2(Math.max(0, vencido - pagadoCuotas));
      res.cuotasAtrasadas = res.atraso > 0.009 ? Math.ceil(res.atraso / ci.cuota - 0.0001) : 0;
      res.proximoPago = saldo > 0.009 ? dueDate(loan, Math.min(cuotasPagadas + 1, ci.n)) : null;
      res.montoSugerido = saldo > 0.009 ? r2(Math.min(saldo, Math.max(res.atraso, ci.cuota))) : 0;
      res.saldado = saldo <= 0.009;
      res.porCobrarHoy = res.atraso;
    } else {
      // Rédito: interés de cada período vencido sobre el capital vigente al inicio del período
      // (los abonos a capital hechos hasta el día de inicio del período reducen la base).
      var tp = tasaPeriodo(loan);
      var capitalAl = function (fecha) {
        var abonado = 0;
        for (var i = 0; i < pagos.length; i++) if (pagos[i].fecha <= fecha) abonado += Number(pagos[i].capital) || 0;
        return Math.max(0, monto - abonado);
      };
      var generado = 0;
      for (var k = 1; k <= K; k++) {
        var cap = capitalAl(dueDate(loan, k - 1));
        if (cap <= 0.009) break;
        generado += cap * tp;
      }
      var capPend = r2(Math.max(0, monto - pagadoCapital));
      var interesPend = r2(generado - pagadoInteres);
      res.capitalPendiente = capPend;
      res.interesGenerado = r2(generado);
      res.interesPendiente = interesPend;             // negativo = rédito adelantado
      res.reditoPeriodo = r2(capPend * tp);
      res.saldo = r2(capPend + Math.max(0, interesPend));
      res.atraso = r2(Math.max(0, interesPend));
      res.cuotasAtrasadas = res.reditoPeriodo > 0 && interesPend > 0.009 ? Math.ceil(interesPend / res.reditoPeriodo - 0.0001) : 0;
      res.saldado = capPend <= 0.009 && interesPend <= 0.009;
      res.proximoPago = null;
      if (!res.saldado) {
        // Primer período cuyo rédito acumulado supera lo pagado de rédito.
        var acum = 0, kk = 0, limite = K + 2000;
        if (tp <= 0) { kk = K + 1; }
        else {
          while (kk < limite) {
            kk++;
            var base = kk <= K ? capitalAl(dueDate(loan, kk - 1)) : capPend;
            acum += base * tp;
            if (acum > pagadoInteres + 0.009) break;
          }
        }
        res.proximoPago = dueDate(loan, Math.max(1, kk));
        if (interesPend > 0.009) res.cuotasAtrasadas = Math.max(1, K - kk + 1);
      }
      res.montoSugerido = res.saldado ? 0 : (interesPend > 0.009 ? interesPend : res.reditoPeriodo);
      res.porCobrarHoy = res.atraso;
    }
    res.diasAtraso = (!res.saldado && res.proximoPago && res.proximoPago < hoy) ? diffDays(res.proximoPago, hoy) : 0;
    return res;
  }

  /** Reparte un pago de cuota fija entre interés y capital, proporcional al préstamo. */
  function repartirCuota(loan, montoNeto) {
    var ci = cuotaInfo(loan);
    var propInt = ci.total > 0 ? ci.interesTotal / ci.total : 0;
    var interes = r2(montoNeto * propInt);
    return { interes: interes, capital: r2(montoNeto - interes) };
  }

  return {
    FREQ: FREQ, r2: r2, addDays: addDays, addMonths: addMonths, diffDays: diffDays,
    dueDate: dueDate, periodsDue: periodsDue, tasaPeriodo: tasaPeriodo,
    cuotaInfo: cuotaInfo, estado: estado, repartirCuota: repartirCuota
  };
})();

if (typeof module !== 'undefined') module.exports = Calc;
