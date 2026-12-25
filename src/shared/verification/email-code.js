import { z } from "zod";

export const maxCodeLength = 12;

export const codeSchema = (length) =>
  z.object({
    code: z
      .string()
      .regex(
        new RegExp(
          "^[0-9]{" + (length ?? "1," + maxCodeLength) + "}(?![\\s\\S])",
        ),
        length
          ? "Enter all " + length + " digits."
          : "Enter the digits from your email.",
      ),
  });
