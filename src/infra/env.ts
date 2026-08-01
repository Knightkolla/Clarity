import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().positive(),
  DATABASE_URL: z.string().min(1),
  MCP_ACCESS_TOKEN: z.string().min(1),
  POLICY_MAX_ORDER_VALUE_PAISE: z.coerce.number().int().nonnegative(),
  MCP_TOKEN_SECRET: z.string().min(1),
});

function loadEnv() {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const missing = result.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`Missing or invalid environment variable(s): ${missing}`);
  }

  return result.data;
}

export const env = loadEnv();
