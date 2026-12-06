import { getAddress, ZeroAddress } from "ethers";

function requireAddress(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be set to the expected address`);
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

export function expectedBaseSepoliaRoles() {
  return {
    owner: requireAddress("BASE_SEPOLIA_OWNER_ADDRESS"),
    registrar: requireAddress("BASE_SEPOLIA_REGISTRAR_ADDRESS"),
  };
}
