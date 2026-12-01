import { Suspense } from "react";
import { DocumentEditor } from "./document-editor";

export default function DocumentPage({ params }: PageProps<"/documents/[id]">) {
  return (
    <Suspense fallback={<p className="p-6 text-muted">Loading document…</p>}>
      <EditorForParams params={params} />
    </Suspense>
  );
}

async function EditorForParams({ params }: Pick<PageProps<"/documents/[id]">, "params">) {
  const { id } = await params;
  return <DocumentEditor key={id} documentId={id} />;
}
