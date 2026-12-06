import { createCn } from "cn/config";

// Teach the class merger the custom theme values, so `text-amount` (a font size) is not mistaken
// for a text color and dropped next to `text-heading`, and `h-hit` (48px) merges like `h-12`.
export const cn = createCn({
  extend: {
    theme: {
      spacing: ["hit"],
    },
    classGroups: {
      "font-size": [{ text: ["amount"] }],
    },
  },
});
