import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    // Las pruebas de integración comparten una instancia de Supabase: en serie es más predecible.
    fileParallelism: false,
  },
})
