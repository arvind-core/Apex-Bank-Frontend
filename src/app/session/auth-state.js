import { createSlice } from "@reduxjs/toolkit";
import * as z from "zod/mini";

export const roleAudience = Object.freeze({
  CUSTOMER: "customer",
  MANAGER: "employee",
  ADMIN: "employee",
});
export const isAudience = (audience) =>
  audience === "customer" || audience === "employee";
export const cookieRoute = (audience, operation) =>
  `/auth${audience === "employee" ? "/employee" : ""}/${operation}`;

const identitySchema = z.strictObject({
  userId: z.uuid(),
  role: z.enum(["CUSTOMER", "MANAGER", "ADMIN"]),
  status: z.literal("ACTIVE"),
});
const bearerFields = {
  accessToken: z
    .string()
    .check(z.maxLength(4096), z.regex(/^[A-Za-z0-9._~+/-]+=*$/)),
  tokenType: z.literal("Bearer"),
  expiresAt: z.iso.datetime(),
};
const renewalSchema = z.strictObject(bearerFields);
const handoffSchema = z.object({
  ...bearerFields,
  status: z.literal("AUTHENTICATED"),
  user: z.object({
    userId: z.uuid(),
    role: z.enum(["CUSTOMER", "MANAGER", "ADMIN"]),
  }),
});

export function parseCredential(payload, { now, renewal }) {
  const parsed = z.safeParse(renewal ? renewalSchema : handoffSchema, payload);
  return parsed.success && Date.parse(parsed.data.expiresAt) > now
    ? parsed.data
    : null;
}

export function parseIdentity(payload, audience) {
  const parsed = z.safeParse(identitySchema, payload);
  return parsed.success && roleAudience[parsed.data.role] === audience
    ? parsed.data
    : null;
}

export const sameIdentity = (a, b) =>
  a?.userId === b?.userId && a?.role === b?.role;

const auth = createSlice({
  name: "auth",
  initialState: { status: "unresolved" },
  reducers: { updateSession: (_, { payload }) => payload },
});

export const { updateSession } = auth.actions;
export const authReducer = auth.reducer;
