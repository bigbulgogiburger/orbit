// 폴더 찾기 API(ORB-217) — 이 PC 의 폴더 이름은 개인 정보다. 전체 owner 만, 127.0.0.1 세션 안에서만.
import { OrbitError } from "../../core/errors.ts";
import { listFolders } from "../folders.ts";
import { route } from "../router.ts";

route("GET", "/api/fs/dirs", ({ app, person, query }) => {
  if (person.role !== "owner") throw new OrbitError("FORBIDDEN", "폴더 찾기는 전체 owner 만 할 수 있어요"); // GUARD:orb217-owner
  return listFolders(app, { path: query.get("path") ?? undefined, hidden: query.get("hidden") === "1" });
});
