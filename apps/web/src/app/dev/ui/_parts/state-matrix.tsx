import { cn } from "@site-saathi/ui/lib/utils";

export type PreviewState = "default" | "hover" | "focus" | "disabled" | "loading" | "empty" | "filled" | "error";

/**
 * Pins an interaction state without interaction: `globals.css` makes the hover and focus variants
 * (and the `focus-ring` utility) also match `data-preview`.
 */
export function previewState(state: PreviewState) {
  if (state === "hover" || state === "focus") {
    return { "data-preview": state };
  }
  if (state === "disabled") {
    return { disabled: true };
  }
  return {};
}

/**
 * Rows of a component against columns of states. `table` suits compact controls (on phones each
 * row stacks); `cards` suits wide fields: each row's states wrap in a grid.
 */
export function StateMatrix<Row extends string, State extends PreviewState>({
  rows,
  states,
  rowLabel,
  stateLabel,
  render,
  layout = "table",
  className,
}: {
  rows: readonly Row[];
  states: readonly State[];
  rowLabel: (row: Row) => string;
  stateLabel: (state: State) => string;
  render: (row: Row, state: State) => React.ReactNode;
  layout?: "table" | "cards";
  className?: string;
}) {
  if (layout === "cards") {
    return (
      <div className={cn("flex flex-col gap-6", className)}>
        {rows.map((row) => (
          <div key={row} className="flex flex-col gap-3 border-b pb-6">
            <p className="text-base font-semibold text-heading">{rowLabel(row)}</p>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,21rem),1fr))] gap-x-6 gap-y-4">
              {states.map((state) => (
                <div key={state} className="flex min-w-0 flex-col gap-2">
                  <span className="text-sm font-semibold text-muted-foreground">{stateLabel(state)}</span>
                  {render(row, state)}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={cn("w-full overflow-x-auto", className)}>
      <table className="w-full border-separate border-spacing-x-3 border-spacing-y-3">
        <thead className="max-lg:sr-only">
          <tr>
            <th scope="col" className="w-32" />
            {states.map((state) => (
              <th key={state} scope="col" className="text-left text-sm font-semibold text-muted-foreground">
                {stateLabel(state)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row} className="max-lg:flex max-lg:flex-col max-lg:gap-3 max-lg:border-b max-lg:pb-4">
              <th scope="row" className="pr-3 text-left align-top text-sm font-semibold text-heading">
                {rowLabel(row)}
              </th>
              {states.map((state) => (
                <td key={state} className="align-top">
                  <span className="mb-1 block text-sm text-muted-foreground lg:hidden">{stateLabel(state)}</span>
                  {render(row, state)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
