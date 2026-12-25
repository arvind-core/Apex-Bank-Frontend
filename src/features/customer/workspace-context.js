import { createContext, useContext } from "react";

export const emptyFilters = Object.freeze({ status: "", accountType: "" });
export const CustomerContext = createContext(null);
export const useCustomer = () => useContext(CustomerContext);
