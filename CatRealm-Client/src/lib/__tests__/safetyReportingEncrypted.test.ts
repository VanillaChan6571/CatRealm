import { describe, expect, it } from 'vitest';
import { reportableSafetyArtifacts } from '../safetyReporting';

describe('encrypted DM safety report selection', () => {
  it('selects the opaque attachment without claiming Central knows its image type', () => {
    const attachmentId = 'a'.repeat(32);
    const artifacts = reportableSafetyArtifacts('', [{
      url: '/uploads/dms/opaque.crdme?sig=secret', encrypted: true,
      type: 'application/octet-stream', attachmentId, keyVersion: 2,
    }]);
    expect(artifacts).toEqual([{
      key: 'attachment:0', kind: 'image', label: 'Encrypted attachment 1',
      evidence: { attachmentIndex: 0, attachmentId, keyVersion: 2 },
      encryptedAttachment: { url: '/uploads/dms/opaque.crdme?sig=secret', attachmentId, keyVersion: 2 },
    }]);
  });

  it('does not offer malformed opaque metadata as a reportable image', () => {
    expect(reportableSafetyArtifacts('', [{ url: '/uploads/dms/opaque.crdme', encrypted: true,
      type: 'application/octet-stream', attachmentId: 'bad', keyVersion: 2 }])).toEqual([]);
  });
});
