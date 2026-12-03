import { isClosedWorkStatus, type WorkContextPage } from "./workContext";

/** Keep recorded steps searchable and intact in storage, but not current in tool replies. */
export function projectWorkContextQuery(page: WorkContextPage) {
  return {
    ...page,
    items: page.items.map(item => {
      const { status } = item.value;
      if (!isClosedWorkStatus(status)) return item;
      const { nextStep, openItems, ...value } = item.value;
      return { ...item, value: { ...value, historicalSteps: { nextStep, openItems } } };
    }),
  };
}
