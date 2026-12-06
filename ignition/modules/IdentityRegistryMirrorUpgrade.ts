import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

export default buildModule("IdentityRegistryMirrorUpgrade", (m) => {
  const proxy = m.contractAt("IdentityRegistryMirror", m.getParameter("proxy"), {
    id: "ExistingMirror",
  });
  const implementation = m.contract("IdentityRegistryMirror");
  m.call(proxy, "upgradeToAndCall", [implementation, "0x"]);
  return { proxy, implementation };
});
