import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// base relativa: funciona en GitHub Pages (/<repo>/), Vercel, Netlify o cualquier subcarpeta
export default defineConfig({
  base: './',
  plugins: [react()],
})
