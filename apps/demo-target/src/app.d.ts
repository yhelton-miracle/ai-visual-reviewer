declare global {
  namespace App {
    interface Locals {
      sessionId: string;
      user: { email: string } | null;
      bug: boolean;
    }
  }
}
export {};
