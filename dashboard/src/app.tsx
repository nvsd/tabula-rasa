import { app } from "doomed";
import { Dashboard } from "./dashboard";
import { data } from "./data";

export default app({ title: "Removals", sync: data, features: [Dashboard], view: () => <Dashboard /> });
