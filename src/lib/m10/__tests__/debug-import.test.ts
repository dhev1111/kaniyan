import * as evaluation from "@/lib/m10/evaluation";

test("debug import", () => {
  console.log("Module keys:", Object.keys(evaluation));
  console.log("isValidEvaluationTransition:", evaluation.isValidEvaluationTransition);
  console.log("typeof:", typeof evaluation.isValidEvaluationTransition);
});