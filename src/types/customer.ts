import type { DeliveryAddress } from "../../firebase-hosting/functions/src/orderDelivery.js";

export type CustomerRecord = {
  deliveryAddress?: DeliveryAddress | null;
  id: string;
  name: string;
  email: string;
  emailNormalized: string;
  phone: string;
  notes: string;
  sourceOrderId: string;
  createdAt: string;
  updatedAt: string;
};
