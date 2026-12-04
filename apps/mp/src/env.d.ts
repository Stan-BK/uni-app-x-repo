/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string
  readonly VITE_AUTH_DEV_BYPASS?: string
  readonly VITE_WEIXIN_SUBSCRIBE_TMPL_REGISTRATION_CONFIRMED?: string
  readonly VITE_WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_STARTING?: string
  readonly VITE_WEIXIN_SUBSCRIBE_TMPL_ACTIVITY_CANCELLED?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module '*.vue' {
  import { DefineComponent } from 'vue'
  // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/ban-types
  const component: DefineComponent<{}, {}, any>
  export default component
}

declare module 'uqrcodejs' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const UQRCode: any
  export default UQRCode
}
