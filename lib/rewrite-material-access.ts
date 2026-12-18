type MaterialOwnership = {
  departmentId: string | null;
  ownerUserId: string | null;
  personalVisible: boolean;
};

// The caller must already have edit access to the destination department.
export function canUseMaterialForRewrite(material: MaterialOwnership, departmentId: string, userId: string) {
  return material.departmentId === departmentId
    || (material.ownerUserId === userId && material.personalVisible);
}
