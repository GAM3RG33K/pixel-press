import { PressDropZone, type PressRoute } from "@/components/PressDropZone";

/** Home: one full-window drop target with native pickers. */
export function PressHome({
  onRoute,
  onTrySample,
}: {
  onRoute: (route: PressRoute) => void;
  /** Development builds only — the shipped app never downloads sample media. */
  onTrySample?: () => void;
}) {
  return (
    <div className="h-full p-6">
      <PressDropZone
        onRoute={onRoute}
        footer={
          onTrySample ? (
            <button
              type="button"
              onClick={onTrySample}
              className="underline decoration-dotted underline-offset-4 transition-colors hover:text-foreground"
            >
              Load a sample clip (dev)
            </button>
          ) : null
        }
      />
    </div>
  );
}
