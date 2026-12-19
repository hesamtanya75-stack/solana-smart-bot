  for (let index = 0; index < identities.length; index += 1) {
    // Array.prototype.every skips sparse slots. Require an own, present
    // identity at every index so a sparse instruction set cannot pass vacuously.
    if (!Object.prototype.hasOwnProperty.call(identities, index) ||
        !isApprovedProgramInstruction(identities[index])) {
      return false;
    }
  }
  return true;
}