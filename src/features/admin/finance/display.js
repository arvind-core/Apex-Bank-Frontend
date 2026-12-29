import { formatInr } from "@/shared/format";
export const money = (value) => formatInr(value, true);
export const orderField = (key) => ({
  key: "sort",
  title: "Order",
  initial: key + ",desc",
  options: [
    [key + ",desc", "Newest first"],
    [key + ",asc", "Oldest first"],
  ],
});
export const sizeField = {
  key: "pageSize",
  title: "Rows per page",
  initial: "20",
  options: ["10", "20", "50", "100"].map((n) => [n, n]),
};
