# Shared interface controls

These components provide consistent buttons, fields, status messages and accessible overlays for the web interface.

- `Overlay.tsx`: portal placement, nested layers, focus handling and modal scroll locking.
- `Drawer.tsx`: drawer overlay variant.
- `Modal.tsx`: modal overlay variant.
- `Popover.tsx`: popover overlay variant.
- `Banner.tsx`: status and error messages.
- `StatusBadge.tsx`: status tone display.
- `fields.tsx`: styled search, select and checkbox fields.
- `NotAllowed.tsx`: shared page access refusal view.
- `classes.ts`: shared button and field classes.
- `Icon.tsx`: outline icons.
- `dismiss.ts`: menu dismissal rules and hook.

Import controls from `@/components/ui/{name}`. Pass the overlay label, open state, dismiss callback and trigger reference so it can restore focus. Use the existing application tokens.

## Changes

New overlay engine and three variants add portals, keyboard layer handling and focus return for source menus, figures and Review.

Changes: Status badges never wrap; fields include a token-styled checkbox and the shared NotAllowed view renders access refusals.

The shared `suggestion-card` style uses inset and muted surface tokens, primary text, and the control radius for clickable sample questions.
