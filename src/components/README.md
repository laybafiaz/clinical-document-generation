# Web interface components

These React components build docgen-web’s workspace shell, skill screens, document screens and source reader.

- `RailNav.tsx`: workspace navigation and Knowledge menu.
- `AppTopbar.tsx`: breadcrumbs and topbar controls.
- `WorkspaceSearch.tsx`: catalog-based workspace suggestions.
- `AiDock.tsx`: platform assistant and source Ask panels.
- `AuthGate.tsx`: browser session handling.
- `Toaster.tsx`: action feedback and focus return.
- `knowledge/`: Knowledge menu, source conversations and Quality Review.
- `ui/`: shared controls and overlays.
- `DocumentWorkspace.tsx`: document workspace composition.
- `DocumentCanvas.tsx`: document content and section controls.
- `DocumentChat.tsx`: section drafting chat.
- `NewDocumentForm.tsx`: document creation with loaded contract 2 sources.
- `SkillStudio.tsx`: skill workspace.
- `SkillCreateStudio.tsx`: skill creation interface.
- `SkillReview.tsx`: skill review interface.
- `decisions/`: document author decisions.
- `questions/`: document author inputs.

Import components through `@/components`. Use application tokens and signed browser clients when extending a screen.

## Changes

Adds Knowledge reading and Review components; the shell now hosts source Ask separately from the platform assistant.
Shared overlays and toasts support keyboard focus and focus return; `PdfPanel` points to current Sources.

Changes: Long breadcrumbs truncate with full-title tooltips and desktop search keeps its width; denied Knowledge pages show the access view.

Source screens now use contract 2 components. `NewDocumentForm` selects loaded sources through the knowledge client and keeps published skills available when the source catalog fails.
