export interface DocumentPanelActions {
  canGenerate: boolean;
  canCompare: boolean;
}

/**
 * Which actions the creator's document panel gets. Generate and Regenerate follow ownership only, never the
 * skill status: the server lets the owner generate at any status and a submission needs a current-version
 * document. Compare needs at least two documents. A tester never gets Generate from this panel.
 */
export function documentPanelActions(args: { isOwner: boolean; iterationCount: number }): DocumentPanelActions {
  return { canGenerate: args.isOwner, canCompare: args.iterationCount > 1 };
}
