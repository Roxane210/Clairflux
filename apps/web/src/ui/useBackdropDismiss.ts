import { useCallback, useRef, type MouseEvent, type PointerEvent, type RefObject } from 'react';

/**
 * Dismisses a native `<dialog>` only when both `pointerdown` and `click` occur
 * directly on the `<dialog>` backdrop, preventing accidental closes when dragging
 * a text selection outside the modal frame.
 */
export function useBackdropDismiss(
  dialogRef: RefObject<HTMLDialogElement | null>,
  onClose: () => void,
): {
  readonly onPointerDown: (event: PointerEvent<HTMLDialogElement>) => void;
  readonly onClick: (event: MouseEvent<HTMLDialogElement>) => void;
} {
  const startedOnBackdropRef = useRef(false);

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLDialogElement>): void => {
      const dialog = dialogRef.current;
      startedOnBackdropRef.current = dialog !== null && event.target === dialog;
    },
    [dialogRef],
  );

  const onClick = useCallback(
    (event: MouseEvent<HTMLDialogElement>): void => {
      const dialog = dialogRef.current;
      const startedOnBackdrop = startedOnBackdropRef.current;
      startedOnBackdropRef.current = false;
      if (startedOnBackdrop && dialog !== null && event.target === dialog) {
        onClose();
      }
    },
    [dialogRef, onClose],
  );

  return { onPointerDown, onClick };
}
