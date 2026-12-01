export type DocumentRow = {
  id: string;
  title: string;
  content: string;
  owner_id: string;
  created_at: string;
  updated_at: string;
};

export type DocumentSummary = Pick<DocumentRow, "id" | "title" | "owner_id" | "updated_at">;

export function displayNameFromEmail(email: string | undefined | null) {
  return email?.split("@")[0] || "Anonymous";
}
