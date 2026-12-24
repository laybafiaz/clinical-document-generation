// The descriptive phrases a skill's **Sources:** line uses for a knowledge-layer document type, mapped onto that
// type's code (documents.document_type_labels, catalogued in tools/docs-loader/catalog.json and the knowledge
// layer's document_types table). A skill author writes "Protocol synopsis." or "tox reports"; the Library labels
// its documents `clinical_study_protocol` or `nonclinical_study_report`. request.ts (resolveDeclaredSources)
// reads this table after its own rules, an exact match and a match on every word of a code, have found nothing.
//
// REVIEW: this table is reviewed with the knowledge layer's owner (Oscar Kennis) and the SMEs. It names codes the
// catalog holds and nothing more: a phrase is added here only when it means exactly one catalogued type, and a
// code the catalog retires is removed here in the same change. The codes are proposed codes, not an approved
// company taxonomy (catalog.json).
//
// Keys are compared after the same normalisation as the declared value (request.ts normaliseSourceTerm: lower
// case, `_` and `-` read as spaces, punctuation stripped, whitespace collapsed, a simple plural trimmed), so they
// are written here plainly, singular or plural, and an alias matches only the whole declared value, never a part.
export const SOURCE_ALIASES: Readonly<Record<string, string>> = {
  // clinical_study_protocol
  protocol: "clinical_study_protocol",
  "protocol synopsis": "clinical_study_protocol",
  "protocol synopses": "clinical_study_protocol",
  "study protocol": "clinical_study_protocol",
  "clinical protocol": "clinical_study_protocol",
  "protocol amendment": "clinical_study_protocol",

  // nonclinical_study_report. "study report" is read as nonclinical: the catalog holds no clinical study report.
  "study report": "nonclinical_study_report",
  "nonclinical report": "nonclinical_study_report",
  "tox report": "nonclinical_study_report",
  "toxicology report": "nonclinical_study_report",
  "toxicology study report": "nonclinical_study_report",
  "pk report": "nonclinical_study_report",
  "pharmacokinetic report": "nonclinical_study_report",

  // nonclinical_memo. "non-clinical" and "nonclinical" are one spelling after normalisation, so one key each.
  "nonclinical memo": "nonclinical_memo",
  "nonclinical memorandum": "nonclinical_memo",

  // nonclinical_overview
  "nonclinical overview": "nonclinical_overview",
  nco: "nonclinical_overview",

  // The catalog's own abbreviations, from its display names.
  asrp: "aggregate_study_risk_profile",
  psr: "psr_form",
  prrp: "protocol_recruitment_and_retention_plan",
  dmp: "data_management_plan",
  references: "reference_list",
};

// The code the qualifier rule below names.
export const NONCLINICAL_STUDY_REPORT = "nonclinical_study_report";

// What a nonclinical study report studied, as ICH M4S / CTD 2.6 and 2.4 name them. A declared value such as
// "Pivotal GLP repeat-dose toxicology study reports" names `nonclinical_study_report` when it is a report, carries
// one of these words and does not say "clinical" (request.ts declaredMatchesLabel). Already normalised, in the form
// of normaliseSourceTerm (lower case, a simple plural trimmed), and one word each. The rule adds the qualified
// phrasings only: "study reports" alone keeps its reviewed alias above, and "clinical pharmacology study report"
// is refused by its word "clinical".
export const NONCLINICAL_REPORT_QUALIFIERS: readonly string[] = [
  "nonclinical",
  "toxicology",
  "toxicity",
  "tox",
  "toxicokinetic",
  "glp",
  "pharmacodynamic",
  "pharmacokinetic",
  "pk",
  "pharmacology",
  "bioanalytical",
  "genotoxicity",
  "mutagenicity",
  "carcinogenicity",
  "reproductive",
  "developmental",
];
