// Lists remember where you were: going Back restores the search, the sort and the scroll position.
import { useEffect, useRef, useState } from "react";
import { useNavigationType, type SetURLSearchParams } from "react-router-dom";

export interface Place { sortKey: string | null; sortAscending: boolean; tableTop: number; pageTop: number }
export interface ListPlace { initial: Place | undefined; save: (place: Place) => void }

const places = new Map<string, Place>();

/** One place per list per history entry. Restored only on Back or Forward; a fresh visit starts at the top. */
export function useListPlace(list: string): ListPlace {
  const navigationType = useNavigationType();
  const [place] = useState<ListPlace>(() => {
    const index = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    const key = `${list}:${index}`;
    return {
      initial: navigationType === "POP" ? places.get(key) : undefined,
      save: (next) => { places.set(key, next); },
    };
  });
  return place;
}

/** Search text kept in the URL. `term` follows the typing after a short pause. */
export function useUrlSearch(params: URLSearchParams, setParams: SetURLSearchParams) {
  const urlSearch = params.get("search") ?? "";
  const [search, setSearch] = useState(urlSearch);
  const [term, setTerm] = useState(urlSearch.trim());
  const lastUrlSearch = useRef(urlSearch);

  // The URL changed by itself, for example a click on the sidebar link.
  useEffect(() => {
    if (urlSearch === lastUrlSearch.current) return;
    lastUrlSearch.current = urlSearch;
    setSearch(urlSearch);
  }, [urlSearch]);

  useEffect(() => {
    const timer = setTimeout(() => {
      const next = search.trim();
      setTerm(next);
      if (next === lastUrlSearch.current) return;
      lastUrlSearch.current = next;
      setParams((current) => {
        const changed = new URLSearchParams(current);
        if (next) changed.set("search", next);
        else changed.delete("search");
        return changed;
      }, { replace: true });
    }, 250);
    return () => clearTimeout(timer);
  }, [search, setParams]);

  return { search, setSearch, term };
}
