import { useState, useEffect, useRef, useCallback } from "react";
import { useAppDispatch } from "app/store";
import { readAndWait } from "database/dbSlice";

const toFetchError = (err: unknown): Error => {
  if (err instanceof Error) return err;
  if (
    err &&
    typeof err === "object" &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string" &&
    (err as { message: string }).message.trim().length > 0
  ) {
    return new Error((err as { message: string }).message);
  }
  if (typeof err === "string" && err.trim().length > 0) {
    return new Error(err);
  }
  return new Error("Unknown error");
};

export function useFetchData<T>(dbKey: string | null | undefined) {
  const dispatch = useAppDispatch();
  const [data, setData] = useState<T | undefined>();
  const [isLoading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);

  const runFetch = useCallback(
    async (key: string) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const readAction = await dispatch(readAndWait(key)).unwrap();
        if (mountedRef.current && requestSeqRef.current === seq) {
          setData(readAction);
          setError(null);
        }
      } catch (err) {
        if (mountedRef.current && requestSeqRef.current === seq) {
          setError(toFetchError(err));
        }
      } finally {
        if (mountedRef.current && requestSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [dispatch]
  );

  useEffect(() => {
    if (!dbKey) {
      requestSeqRef.current += 1;
      setData(undefined);
      setError(null);
      setLoading(false);
      return;
    }

    void runFetch(dbKey);

    return () => {
      requestSeqRef.current += 1;
    };
  }, [dbKey, runFetch]);

  const reload = useCallback(async () => {
    if (!dbKey) return;
    await runFetch(dbKey);
  }, [dbKey, runFetch]);

  return { data, isLoading, error, reload };
}
