import { getAddress, ZeroAddress } from "ethers";

function requireAddress(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be set to the expected Sepolia address`);
  }
  const address = getAddress(value);
  if (address === ZeroAddress) {
    throw new Error(`${name} must be nonzero`);
  }
  return address;
}

export function expectedSepoliaRoles() {
  return {
    owner: requireAddress("CONFIDENTIAL_CHAIN_OWNER_ADDRESS"),
    registrar: requireAddress("CONFIDENTIAL_CHAIN_REGISTRAR_ADDRESS"),
  };
}
