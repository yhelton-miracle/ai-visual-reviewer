declare global {
  namespace App {
    interface Locals {
      user: {
        /** orchestrator user id; null only when the orchestrator was unreachable at sign-in */
        id: string | null;
        provider: string;
        login: string;
        name: string | null;
        image: string | null;
        dev: boolean;
      } | null;
      /** GitHub OAuth token (server-side only, never returned from load). */
      accessToken: string | undefined;
      /** Auth.js CSRF token for sign-in/out forms (page requests only). */
      csrfToken: string | null;
    }
  }
}

export {};
