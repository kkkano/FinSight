import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const rawBuildId = process.env.FRONTEND_BUILD_ID?.trim() || 'local'
const serviceWorkerBuildId = rawBuildId.replace(/[^A-Za-z0-9._-]/g, '-') || 'local'
const serviceWorkerUrl = `/sw.js?v=${encodeURIComponent(serviceWorkerBuildId)}`

const applicationVersion: Plugin = {
  name: 'application-version',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'app-version.json', source: JSON.stringify({ build_id: serviceWorkerBuildId }) })
  },
}

const versionedServiceWorkerRegistration = {
  name: 'versioned-service-worker-registration',
  apply: 'build' as const,
  transformIndexHtml() {
    return [
      {
        tag: 'script',
        attrs: { id: 'finsight-service-worker-registration' },
        children: `if ('serviceWorker' in navigator) { window.addEventListener('load', () => { navigator.serviceWorker.register(${JSON.stringify(serviceWorkerUrl)}, { scope: '/' }) }) }`,
        injectTo: 'head' as const,
      },
    ]
  },
}

// https://vitejs.dev/config/
export default defineConfig({
  server: {
    fs: { allow: [fileURLToPath(new URL('.', import.meta.url)), realpathSync(fileURLToPath(new URL('./node_modules', import.meta.url)))] },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'logo.svg'],
      manifest: {
        name: 'FinSight AI',
        short_name: 'FinSight',
        description: '原生多智能体自主金融研究与可视化工作台',
        theme_color: '#000000',
        background_color: '#000000',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        lang: 'zh-CN',
        icons: [
          {
            src: '/logo.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
          {
            src: '/logo.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // 刷新必须先取服务器 HTML，不能继续由旧 app shell 启动上一版客户端。
        navigateFallback: null,
        globIgnores: ['**/app-version.json', '**/vendor-echarts-*.js', '**/EChartRuntime-*.js'],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname === '/app-version.json',
            handler: 'NetworkOnly',
          },
          {
            // API（包括 SSE）始终直连网络，禁止进入 Service Worker 缓存。
            urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly',
          },
          {
            urlPattern: ({ request, url }) => request.mode === 'navigate' && !url.pathname.startsWith('/api/'),
            handler: 'NetworkFirst',
            options: { cacheName: 'finsight-navigation', expiration: { maxEntries: 8 } },
          },
          {
            urlPattern: ({ request, url }) =>
              !url.pathname.startsWith('/api/')
              && ['style', 'script', 'worker', 'font', 'image'].includes(request.destination),
            handler: 'CacheFirst',
            options: {
              cacheName: 'finsight-static-assets',
              expiration: {
                maxEntries: 128,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
            },
          },
        ],
      },
    }),
    versionedServiceWorkerRegistration,
    applicationVersion,
  ],
  define: {
    'process.env': {},
    'import.meta.env.VITE_APP_BUILD_ID': JSON.stringify(serviceWorkerBuildId),
  },
  build: {
    // 图表按需加载，包名精确匹配可避免 react-markdown、图标等误入 React 核心包。
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-echarts', test: /node_modules[\\/](echarts|zrender)[\\/]/ },
            { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/ },
            { name: 'vendor-markdown', test: /node_modules[\\/](react-markdown|remark-|rehype-|unified|mdast-)/ },
            { name: 'vendor-icons', test: /node_modules[\\/]lucide-react[\\/]/ },
          ],
        },
      },
    },
  },
})
