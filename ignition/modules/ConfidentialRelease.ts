import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import Confidential from "./Confidential.js";

export default buildModule("ConfidentialRelease", (m) => {
  const contracts = m.useModule(Confidential);
  const registrar = m.getParameter<string>("registrar");
  m.call(contracts.identityRegistry, "setRegistrar", [registrar, true]);
  return contracts;
});
