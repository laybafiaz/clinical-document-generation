"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { LibrarySourcePicker } from "@/components/LibrarySourcePicker";
import { backend, type BackendSkillSummary } from "@/lib/client/backend";
import { toast } from "@/lib/client/toast";

/** Start a document from a published Skill Studio skill and its Library sources, then open it to generate. */
export function NewDocumentForm() {
  const router = useRouter();
  const [skills, setSkills] = useState<BackendSkillSummary[] | null>(null);
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [skillId, setSkillId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    backend
      .documentSkills()
      .then((rows) => {
        if (alive) setSkills(rows);
      })
      .catch((err) => {
        if (!alive) return;
        setSkills([]);
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || !skillId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await backend.startDocument(skillId, title.trim(), sourceIds);
      toast.success(`Created ${created.title}`);
      router.push(`/docgen/${encodeURIComponent(created.id)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <main className="min-h-0 flex-1 overflow-y-auto bg-[#f6f7f9]">
        <div className="mx-auto max-w-[560px] px-8 pb-16 pt-10">
          <p className="eyebrow mb-1.5">DocGen</p>
          <h1 className="title-mark mb-2 text-[28px] font-bold tracking-[-0.03em]">New document</h1>
          <p className="mb-6 text-[13.5px] leading-[1.55] text-muted">
            Choose a published skill from Skill Studio, the Library documents to draw on, and name the document. You
            generate it on the next page.
          </p>
          <form onSubmit={submit} className="surface-card grid gap-3 px-5 py-5">
            <label className="grid gap-1 text-[12px] font-medium text-muted">
              Document title
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="For example: Week 40 safety digest"
                className="rounded-lg border border-hairline px-3 py-2 text-[13px] font-normal text-[#111]"
              />
            </label>
            <label className="grid gap-1 text-[12px] font-medium text-muted">
              Published skill
              <select
                value={skillId}
                disabled={skills === null}
                onChange={(event) => setSkillId(event.target.value)}
                className="rounded-lg border border-hairline px-3 py-2 text-[13px] font-normal text-[#111]"
              >
                <option value="">{skills === null ? "Loading skills…" : "Choose a published skill…"}</option>
                {(skills ?? []).map((skill) => (
                  <option key={skill.id} value={skill.id}>
                    {skill.name}
                  </option>
                ))}
              </select>
            </label>
            {skills !== null && skills.length === 0 && !error && (
              <p className="text-[13px] text-muted">No published skills are available yet.</p>
            )}
            <LibrarySourcePicker value={sourceIds} onChange={setSourceIds} disabled={busy} />
            {error && (
              <p role="alert" className="text-[13px] text-[#9a3d3a]">
                {error}
              </p>
            )}
            <div className="mt-1 flex justify-end gap-2">
              <Link href="/docgen" className="btn btn-secondary">
                Cancel
              </Link>
              <button type="submit" className="btn btn-primary" disabled={busy || !title.trim() || !skillId}>
                {busy ? "Creating…" : "Create Document"}
              </button>
            </div>
          </form>
        </div>
      </main>
    </div>
  );
}
