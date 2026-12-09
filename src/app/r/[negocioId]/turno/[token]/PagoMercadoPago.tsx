"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { initMercadoPago, Payment } from "@mercadopago/sdk-react";
import { pagarTurno } from "./actions";

// Formulario de pago oficial de Mercado Pago (Payment Brick) dentro de la
// app. Los datos de la tarjeta los maneja MP: acá solo llega un token de un
// solo uso, que el servidor usa para cobrar con la cuenta del negocio.
// Medios: tarjetas y, si hay preferencia, cuenta de Mercado Pago. Efectivo
// (Abitab/Red Pagos) queda afuera a propósito: queda pendiente días y la
// reserva se retiene 15 minutos.
export default function PagoMercadoPago({
  token,
  publicKey,
  monto,
  preferenciaId,
  emailCliente,
}: {
  token: string;
  publicKey: string;
  monto: number;
  preferenciaId: string | null;
  emailCliente: string | null;
}) {
  const router = useRouter();
  const [mensaje, setMensaje] = useState<string | null>(null);

  // Antes de montar el Brick (sus efectos corren antes que los de este
  // componente). Es idempotente: solo reinicia si cambia la public_key.
  initMercadoPago(publicKey, { locale: "es-UY" });

  // Objetos estables: si cambian en cada render, el Brick se vuelve a montar.
  const initialization = useMemo(
    () => ({
      amount: monto,
      ...(preferenciaId ? { preferenceId: preferenciaId } : {}),
      ...(emailCliente ? { payer: { email: emailCliente } } : {}),
    }),
    [monto, preferenciaId, emailCliente],
  );
  const customization = useMemo(
    () => ({
      paymentMethods: {
        creditCard: "all" as const,
        debitCard: "all" as const,
        prepaidCard: "all" as const,
        ...(preferenciaId ? { mercadoPago: "all" as const } : {}),
        maxInstallments: 1,
      },
    }),
    [preferenciaId],
  );

  return (
    <div className="space-y-3">
      <Payment
        initialization={initialization}
        customization={customization}
        onSubmit={async ({ selectedPaymentMethod, formData }) => {
          // "Cuenta de Mercado Pago" la resuelve el Brick con la preferencia
          // (el cliente sigue en MP y vuelve por back_urls + webhook).
          if (!["creditCard", "debitCard", "prepaidCard"].includes(selectedPaymentMethod)) return;

          setMensaje(null);
          const resultado = await pagarTurno(token, formData);
          if (resultado.estado === "confirmado") {
            router.refresh();
            return;
          }
          setMensaje(resultado.mensaje);
          // Rechazado o error: el Brick vuelve a quedar listo para otro intento.
          throw new Error(resultado.mensaje);
        }}
        onError={(error) => console.error("[pago] Brick:", error)}
      />
      {mensaje && <p className="text-arcilla-600 text-sm">{mensaje}</p>}
    </div>
  );
}
