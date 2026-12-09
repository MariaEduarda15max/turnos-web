"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { initMercadoPago, Payment } from "@mercadopago/sdk-react";
import type { IPaymentFormData } from "@mercadopago/sdk-react/esm/bricks/payment/type";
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

  // Callbacks estables: el componente de MP vuelve a montar el Brick cada
  // vez que cambia onSubmit/onError (están en las dependencias de su
  // useEffect), y eso borraría lo que el cliente ya cargó.
  const onSubmit = useCallback(
    async ({ selectedPaymentMethod, formData }: IPaymentFormData) => {
      console.info("[pago] envío del Brick:", selectedPaymentMethod);
      // Con tarjeta el Brick entrega un token. Sin token (Cuenta de Mercado
      // Pago), el Brick sigue solo con la preferencia y vuelve por
      // back_urls + webhook. Se mira el token y no el nombre del medio
      // porque la doc y los tipos no coinciden en cómo se llama.
      if (!formData?.token) return;

      setMensaje(null);
      const resultado = await pagarTurno(token, formData);
      console.info("[pago] resultado:", resultado.estado);
      if (resultado.estado === "confirmado") {
        router.refresh();
        return;
      }
      setMensaje(resultado.mensaje);
      // Rechazado o error: el Brick vuelve a quedar listo para otro intento.
      throw new Error(resultado.mensaje);
    },
    [token, router],
  );
  const onError = useCallback((error: unknown) => console.error("[pago] Brick:", error), []);

  return (
    <div className="space-y-3">
      <Payment
        initialization={initialization}
        customization={customization}
        onSubmit={onSubmit}
        onError={onError}
      />
      {mensaje && <p className="text-arcilla-600 text-sm">{mensaje}</p>}
    </div>
  );
}
