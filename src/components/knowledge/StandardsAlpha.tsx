import { Banner } from "@/components/ui/Banner";
import { StatusBadge } from "@/components/ui/StatusBadge";
export function StandardsAlpha({ area = "Standards" }: { area?: string }) {
  return (
    <div className="knowledge-page">
      <h1>
        {area} <StatusBadge tone="warning">ALPHA</StatusBadge>
      </h1>
      <Banner tone="info" label="Alpha: in testing.">
        {" "}
        Standards move from Draft to In review. An Approved version records its approver, approval date and version.
        Retired versions remain in the history. Approval and version history are not available yet. No standards on this
        page are active or used by document generation.
      </Banner>
      <p className="knowledge-count">No standards are active here. This page is in testing.</p>
      <dl className="knowledge-standard-states">
        <dt>Draft</dt>
        <dd>Prepared for review.</dd>
        <dt>In review</dt>
        <dd>Being checked before approval.</dd>
        <dt>Approved</dt>
        <dd>An approved version records its approver, approval date and version.</dd>
        <dt>Retired</dt>
        <dd>Retained in version history after use ends.</dd>
      </dl>
    </div>
  );
}
