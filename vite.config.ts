import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        strictExecutionOrder: true,
        codeSplitting: {
          minSize: 20_000,
          groups: [
            {
              name: 'echarts-vendor',
              test: /node_modules[\\/]echarts/,
              priority: 30,
              minSize: 100_000,
              maxSize: 350_000,
            },
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|react-router-dom)/,
              priority: 20,
              minSize: 50_000,
              maxSize: 350_000,
            },
            {
              name: 'vendor',
              test: /node_modules[\\/]/,
              priority: 10,
              minSize: 50_000,
              maxSize: 350_000,
            },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      '/api/weather': {
        target: 'https://nq2tuphf9j.re.qweatherapi.com/v7',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/weather/, ''),
      },
      '/api/geo': {
        target: 'https://geoapi.qweather.com/v2',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/geo/, ''),
      },
    },
  },
})
