import { createPlainAsyncThunk as createAsyncThunk } from "core/plainAsyncThunk";
import { fetchUserData } from "../client/fetchUserData";

export const fetchUserDataThunk = createAsyncThunk<
    any,
    { types: string | string[]; userId: string; includeDeleted?: boolean }
>("db/fetchUserData", async ({ types, userId, includeDeleted }, { extra }) => {
    const { db } = extra;
    if (!db) {
        console.error("Database not available in fetchUserDataThunk");
        throw new Error("Database not available");
    }
    if (Array.isArray(types)) {
        return await fetchUserData(db, types, userId, { includeDeleted });
    }
    return await fetchUserData(db, types, userId, { includeDeleted });
});
