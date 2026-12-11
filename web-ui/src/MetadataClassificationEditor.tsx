import type { ComponentProps } from "react";
import { MetadataSecurityStringEditor } from "./MetadataSecurityStringEditor";
import { SecurityTagCatalog } from "./SecurityTagCatalog";

// Both a selected directory row and a direct dimension link use the same
// editors and mutation recovery. The enclosing workspace owns navigation.
export function MetadataClassificationEditor({
  manageTags,
  onManageTags,
  metadataRevision,
  securityRevision,
  ...editor
}: ComponentProps<typeof MetadataSecurityStringEditor> & {
  dimensionId: string;
  metadataRevision: number | null;
  securityRevision?: number;
  manageTags: boolean;
  onManageTags: (value: boolean) => void;
}) {
  return (
    <>
      <nav
        aria-label="Classification editor"
        className="metadata-classification-tabs"
      >
        <button
          type="button"
          aria-current={!manageTags ? "page" : undefined}
          onClick={() => onManageTags(false)}
        >
          Access tags
        </button>
        <button
          type="button"
          aria-current={manageTags ? "page" : undefined}
          onClick={() => onManageTags(true)}
        >
          Manage tags
        </button>
      </nav>
      {manageTags ? (
        <SecurityTagCatalog
          app={editor.app}
          catalog={editor.catalog}
          dimensionId={editor.dimensionId}
          metadataRevision={metadataRevision}
          securityRevision={securityRevision}
          onChanged={editor.onChanged}
        />
      ) : (
        <MetadataSecurityStringEditor {...editor} />
      )}
    </>
  );
}
