import { deferred } from "@/src/components/deferred";

// The emoji keyboard and its animation engine are large: they are downloaded
// apart, not with the application.
export default deferred(() => import("./emojiKeyboardImpl"));
