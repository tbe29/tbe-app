/// <reference types="vite/client" />

declare const __MYLIFE_ENABLE_TEST_HARNESS__: boolean

interface ImportMetaEnv {
  readonly VITE_GOOGLE_CLIENT_ID?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
