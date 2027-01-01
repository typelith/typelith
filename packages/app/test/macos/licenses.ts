import { licenses } from "@lapisui/app/licenses";
const notices = await licenses();
console.log("licenses", notices.length > 0, notices.every(item => item.name && item.text));
