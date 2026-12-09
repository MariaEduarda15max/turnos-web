"use server";

import { crearClientePublico } from "@/lib/supabase/publico";
import { esHoraValida, fechaMontevideo } from "@/lib/fechas";
import { cobroOnline, crearPagoTarjeta, esFormularioTarjeta, motivoRechazo, tokenDelNegocio } from "@/lib/mp";

export type EstadoAccionToken = { error: string | null; ok: boolean };

const estadoInicial: EstadoAccionToken = { error: null, ok: false };

export async function cancelarTurno(
  token: string,
  _estadoPrevio: EstadoAccionToken,
): Promise<EstadoAccionToken> {
  const supabase = crearClientePublico();

  const { error } = await supabase
    .from("turnos")
    .update({ estado: "cancelado" })
    .eq("token_acceso", token)
    .eq("estado", "confirmado"); // no "cancela" algo ya cancelado/completado

  if (error) return { ...estadoInicial, error: error.message };
  return { error: null, ok: true };
}

export async function reprogramarTurno(
  token: string,
  dia: string,
  hora: string,
  _estadoPrevio: EstadoAccionToken,
): Promise<EstadoAccionToken> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || !esHoraValida(hora)) {
    return { ...estadoInicial, error: "Fecha u hora inválida. Volvé a elegir el horario." };
  }

  const supabase = crearClientePublico();

  const { data: turno } = await supabase
    .from("turnos")
    .select("id")
    .eq("token_acceso", token)
    .eq("estado", "confirmado")
    .maybeSingle();

  if (!turno) return { ...estadoInicial, error: "No se encontró el turno." };

  const inicio = fechaMontevideo(dia, hora);

  const { error } = await supabase
    .from("turnos")
    .update({ inicio: inicio.toISOString() })
    .eq("id", turno.id);

  if (error) {
    // Mismo constraint anti-solapamiento que al reservar por primera vez.
    if (error.code === "23P01") {
      return { ...estadoInicial, error: "Uy, justo se ocupó ese horario. Elegí otro." };
    }
    return { ...estadoInicial, error: error.message };
  }

  return { error: null, ok: true };
}
// ── Pago con tarjeta (Payment Brick) ────────────────────────────────────
export type ResultadoPago =
  | { estado: "confirmado" }
  | { estado: "revision"; mensaje: string }
  | { estado: "rechazado"; mensaje: string }
  | { estado: "error"; mensaje: string };

// Recibe lo que el Brick entrega en onSubmit y cobra con el token del
// negocio. No se confía en nada del navegador salvo los datos de la
// tarjeta tokenizada: turno, monto y negocio salen de la base.
export async function pagarTurno(token: string, form: unknown): Promise<ResultadoPago> {
  if (!esFormularioTarjeta(form)) {
    return { estado: "error", mensaje: "Faltan datos de la tarjeta. Volvé a intentar." };
  }

  const supabase = crearClientePublico();
  const { data: turno } = await supabase
    .from("turnos")
    .select("id, negocio_id, servicio_id, estado, expira_en, servicios(nombre), negocios(nombre)")
    .eq("token_acceso", token)
    .maybeSingle();

  if (!turno) return { estado: "error", mensaje: "No encontramos el turno." };
  if (turno.estado === "confirmado") return { estado: "confirmado" };
  // No cobrar una reserva que ya venció: el horario puede ser de otro.
  if (turno.estado !== "pendiente_pago" || !turno.expira_en || new Date(turno.expira_en).getTime() <= Date.now()) {
    return { estado: "error", mensaje: "La reserva venció. Volvé a reservar el horario para pagar." };
  }

  const cobro = await cobroOnline(turno.negocio_id, turno.servicio_id);
  const mp = await tokenDelNegocio(turno.negocio_id).catch(() => null);
  if (!cobro || !mp) {
    return { estado: "error", mensaje: "Este negocio no tiene el cobro online disponible ahora." };
  }

  const servicio = turno.servicios as unknown as { nombre: string } | null;
  const negocio = turno.negocios as unknown as { nombre: string } | null;
  const pago = await crearPagoTarjeta(mp.accessToken, {
    negocioId: turno.negocio_id,
    turnoId: turno.id,
    descripcion: `${cobro.esSena ? "Seña · " : ""}${servicio?.nombre ?? "Turno"} · ${negocio?.nombre ?? ""}`.slice(0, 250),
    monto: cobro.monto,
    form,
  });
  if (!pago.ok) return { estado: "error", mensaje: pago.mensaje };

  if (pago.status !== "approved") {
    return { estado: "rechazado", mensaje: motivoRechazo(pago.statusDetail) };
  }

  // Aprobado: se registra ya, sin esperar el webhook (que llega después y
  // no duplica: registrar_pago_online es idempotente por referencia).
  const { data: resultado, error } = await supabase.rpc("registrar_pago_online", {
    negocio_id_param: turno.negocio_id,
    turno_id_param: turno.id,
    referencia_param: pago.id,
    monto_param: pago.monto,
    moneda_param: pago.moneda === "USD" ? "USD" : "UYU",
    estado_mp: pago.status,
  });

  if (error) {
    // El cobro salió; si la base falló, el webhook lo registra igual.
    console.error("[pago] registrar_pago_online:", error.message);
    return { estado: "confirmado" };
  }
  if (resultado === "revision") {
    return {
      estado: "revision",
      mensaje: "Recibimos tu pago, pero el horario ya no estaba disponible. El negocio te va a devolver el dinero o coordinar otro horario.",
    };
  }
  return { estado: "confirmado" };
}
