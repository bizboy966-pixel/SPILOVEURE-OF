import { deferred } from "@/src/components/deferred";

// Administration pages are downloaded apart: members never receive them.
export default deferred(() => import("@/src/adminScreens/AdminAshtecDiag"));
