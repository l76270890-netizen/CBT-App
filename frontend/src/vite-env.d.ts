interface ImportMetaEnv {
  readonly PROD: boolean
  readonly DEV: boolean
  readonly MODE: string
  readonly VITE_API_URL?: string
  readonly VITE_SCHOOL_ID?: string
  readonly VITE_APP_MODE?: string
  readonly VITE_SOCIAL_INSTAGRAM_URL?: string
  readonly VITE_SOCIAL_FACEBOOK_URL?: string
  readonly VITE_SOCIAL_YOUTUBE_URL?: string
  readonly VITE_SOCIAL_TIKTOK_URL?: string
  readonly VITE_SOCIAL_X_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module '*.css' {
    const content: Record<string,string>;
    export default content;
}

declare module '*.png' {
    const src: string;
    export default src;
}
