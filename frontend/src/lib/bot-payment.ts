// Owner's rule: a hosted bot shows one payment gateway. PanelPay is the normal one; when the admin switches
// FamGateway on for a bot, PanelPay is hidden and only FamGateway (famgateway.in) shows. Mirrors `hiddenPaymentKeys`
// in server/src/routes/bot-shop.js, which refuses the hidden gateway's keys; change both together.
export type PaymentGateway = "panelpay" | "famgateway";

export const paymentGateway = (settings: { famgateway?: boolean }): PaymentGateway => (settings.famgateway ? "famgateway" : "panelpay");

/** The settings the Payment card saves for the gateway that is showing; the hidden gateway's keys are never sent. */
export const paymentKeys = (gateway: PaymentGateway): string[] => (gateway === "famgateway" ? ["famgateway_api_key"] : ["fampay_api_key", "paytm_gateway_api_key"]);
