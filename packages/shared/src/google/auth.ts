import { google } from "googleapis";

export const GOOGLE_SCOPES = ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/spreadsheets"];

/** Service account auth from GOOGLE_APPLICATION_CREDENTIALS (path to the JSON key). */
export function getGoogleAuth() {
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) throw new Error("GOOGLE_APPLICATION_CREDENTIALS is not set");
  return new google.auth.GoogleAuth({ scopes: GOOGLE_SCOPES });
}
